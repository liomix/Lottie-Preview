#!/usr/bin/env node
/**
 * 零依赖静态服务器
 * 入口: /main/  ·  静态根: 项目根（这样 /main 里的页面能取到 ../demo）
 *
 * API（纯静态托管没有，前端会自动降级）：
 *   POST /api/collect  { path }  复制一份到收藏目录
 *   GET  /api/collect            列出收藏目录下的动画
 *   POST /api/copy     { path }  把文件放进 Windows 剪贴板（可直接 Ctrl+V 粘贴）
 *
 * 用法: node main/server.mjs [--open] [端口]
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync, watch } from 'node:fs';
import { copyFile, mkdir, readdir, unlink, stat as statFile } from 'node:fs/promises';
import { exec, execFile } from 'node:child_process';
import { basename, extname, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildIndex, indexFromItems, readMeta, signatureOf, writeIndex } from './tools/build-manifest.mjs';
import { extOf, isImage } from './lib/image-size.mjs';
import { loadConfig } from './lib/config.mjs';
import { banner, info, ok, warn, fail, dim } from './lib/logger.mjs';

const root = normalize(fileURLToPath(new URL('..', import.meta.url))).replace(/[\\/]+$/, ''); // 项目根（去掉尾部分隔符）
const config = loadConfig(root);
const { demoDir, collectDir } = config;
const sseClients = new Set();
const args = process.argv.slice(2);
const open = args.includes('--open');
const port = Number(args.find((a) => /^\d+$/.test(a)) || process.env.PORT || 4173);
const execFileAsync = promisify(execFile);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** 能被预览、收藏、复制的文件：Lottie 与常见图片 */
const MEDIA_EXT = /\.(json|svg|png|jpe?g|gif|webp)$/i;

const redirect = (res, location) => res.writeHead(302, { location }).end();
const plain = (res, code, text) =>
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }).end(text);
const json = (res, code, body) =>
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));

/** 客户端可能带一串 ETag（逗号分隔），也可能带 *；弱验证器前缀 W/ 不参与比较 */
const matchesEtag = (header, etag) =>
  Boolean(header) &&
  header.split(',').some((tag) => {
    const value = tag.trim();
    return value === '*' || value.replace(/^W\//, '') === etag.replace(/^W\//, '');
  });

/** 读取请求体里的 { path } / { paths } —— 批量删除可能带上千条路径，留足 256KB */
const MAX_BODY = 256 * 1024;

async function readPayload(req, res) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) {
      json(res, 413, { error: 'payload too large' });
      return null;
    }
  }
  try {
    return JSON.parse(body || '{}');
  } catch {
    json(res, 400, { error: 'bad json' });
    return null;
  }
}

/** 逻辑根 → 真实目录；前端只认识 demo/ 与 collect/ 这两个前缀 */
const ROOTS = { demo: demoDir, collect: collectDir };

/** 静态服务里的两个虚拟挂载点，顺序无关，前缀不重叠 */
const MOUNTS = [
  ['/demo/', demoDir],
  ['/collect/', collectDir],
];

/** 把 demo/x.json、collect/y.png 这类逻辑路径安全地落到磁盘上 */
function resolveInside(raw) {
  const rel = String(raw || '').replace(/\\/g, '/');
  if (!rel) return null;

  const cut = rel.indexOf('/');
  const base = ROOTS[rel.slice(0, cut)];
  const inside = rel.slice(cut + 1);
  if (!base || !inside || !MEDIA_EXT.test(inside)) return null;
  // 只拦真正的「上一级」段，文件名里带 .. 的是合法文件
  if (inside.split('/').some((part) => part === '..')) return null;

  const full = normalize(join(base, inside));
  return full.startsWith(base + sep) ? full : null;
}

/** POST /api/collect —— 复制一份到 main/collect/ */
async function handleCollect(req, res) {
  const payload = await readPayload(req, res);
  if (!payload) return;

  const source = resolveInside(payload.path);
  if (!source) return json(res, 400, { error: 'invalid path' });

  try {
    await statFile(source);
  } catch {
    return json(res, 404, { error: 'source not found' });
  }

  const name = basename(source);
  await mkdir(collectDir, { recursive: true });
  await copyFile(source, join(collectDir, name));
  ok(`收藏 ${payload.path} → ${dim(join(collectDir, name))}`);
  return json(res, 200, { ok: true, name, path: `collect/${name}` });
}

/** 收藏文件的元信息缓存：文件名 → { z 大小, m 修改时间, meta } */
const collectMeta = new Map();

/** 一个收藏文件的元信息；大小和修改时间都没变就不再解析 */
async function collectEntry(name) {
  const file = join(collectDir, name);
  let info;
  try {
    info = await statFile(file);
  } catch {
    return null; // 读列表途中被删了
  }

  const hit = collectMeta.get(name);
  if (hit && hit.z === info.size && hit.m === info.mtimeMs) return { name, meta: hit.meta };

  // 坏文件也照常列出，交给前端报错
  const meta = (await readMeta(file, name)) || (isImage(name)
    ? { t: 'image', w: 0, h: 0, b: info.size }
    : { t: 'lottie', w: 0, h: 0, fr: 60, f: 0, d: 0, b: info.size });
  collectMeta.set(name, { z: info.size, m: info.mtimeMs, meta });
  return { name, meta };
}

/** GET /api/collect —— 收藏列表（带元信息，前端直接渲染） */
async function handleCollectList(res) {
  let names = [];
  try {
    names = (await readdir(collectDir)).filter((name) => MEDIA_EXT.test(name));
  } catch {
    collectMeta.clear();
    return json(res, 200, { count: 0, items: [], root: collectDir });
  }

  const entries = await Promise.all(names.map(collectEntry));
  const alive = new Set(names);
  for (const name of collectMeta.keys()) if (!alive.has(name)) collectMeta.delete(name);

  const items = entries
    .filter(Boolean)
    .map(({ name, meta }) => ({ n: name.replace(/\.[^.]+$/, ''), x: extOf(name), ...meta }))
    .sort((a, b) => a.n.localeCompare(b.n));

  return json(res, 200, { count: items.length, items, root: collectDir });
}

/** POST /api/copy —— 把文件放进 Windows 剪贴板（CF_HDROP，可直接粘贴到资源管理器） */
async function handleCopyFile(req, res) {
  const payload = await readPayload(req, res);
  if (!payload) return;

  const source = resolveInside(payload.path);
  if (!source) return json(res, 400, { error: 'invalid path' });

  try {
    await statFile(source);
  } catch {
    return json(res, 404, { error: 'source not found' });
  }

  if (process.platform !== 'win32') {
    return json(res, 501, { error: 'clipboard file drop is windows only' });
  }

  // Set-Clipboard -Path 直接把文件写进拖放剪贴板，资源管理器 / IDE 里可 Ctrl+V 粘贴
  const script = "$ErrorActionPreference = 'Stop'; Set-Clipboard -Path $env:LP_FILE";

  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
        { env: { ...process.env, LP_FILE: source }, timeout: 20000, windowsHide: true }
      );
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      // 剪贴板偶尔被别的程序占用，稍等再试
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }

  if (lastError) {
    const detail = String(lastError.stderr || lastError.message || lastError).trim().slice(0, 300);
    fail(`复制失败 ${lastError.killed ? 'timeout' : `code=${lastError.code}`} ${detail}`);
    return json(res, 500, { error: 'clipboard failed', detail });
  }

  ok(`复制 ${payload.path} → 剪贴板`);
  return json(res, 200, { ok: true, path: payload.path });
}


/** POST /api/uncollect —— 从收藏夹删掉一份 */
async function handleUncollect(req, res) {
  const payload = await readPayload(req, res);
  if (!payload) return;

  const target = resolveInside(payload.path);
  if (!target) return json(res, 400, { error: 'invalid path' });

  try {
    await unlink(target);
  } catch {
    return json(res, 404, { error: 'not found' });
  }

  ok(`取消收藏 ${payload.path}`);
  return json(res, 200, { ok: true });
}


/** POST /api/delete —— 删一个或一批：{ path } 或 { paths: [] } */
async function handleDelete(req, res) {
  const payload = await readPayload(req, res);
  if (!payload) return;

  const list = (Array.isArray(payload.paths) ? payload.paths : [payload.path]).filter(Boolean);
  if (!list.length) return json(res, 400, { error: 'no path' });

  // 批量删除不该一个一个排队等：先全部发出去，再收结果
  const results = await Promise.all(list.map(async (raw) => {
    const target = resolveInside(raw);
    if (!target) return { raw, error: 'invalid path' };
    try {
      await unlink(target);
      return { raw, ok: true };
    } catch {
      return { raw, error: 'not found' };
    }
  }));

  const deleted = results.filter((r) => r.ok).map((r) => r.raw);
  const failed = results.filter((r) => !r.ok).map((r) => ({ path: r.raw, error: r.error }));

  if (deleted.length) ok(`删除 ${deleted.length > 1 ? `${deleted.length} 个文件` : deleted[0]}`);
  if (failed.length) warn(`${failed.length} 个没删掉`);

  // demo 里的文件直接在索引里划掉：重扫两千个动画要三秒，这里只要几毫秒
  const demoGone = deleted.filter((path) => path.startsWith('demo/'));
  if (demoGone.length) await dropFromIndex(demoGone);

  return json(res, deleted.length ? 200 : 404, { ok: deleted.length > 0, deleted, failed });
}

/* ── 索引自动重建 + 实时推送 ───────────────────────────────── */

let building = false;
let queued = false;
let debounceTimer = null;
let lastSignature = '';
let currentIndex = null; // 最近一次算好的整份索引，删除时就地改它

function broadcast(payload) {
  const chunk = `event: index\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(chunk);
    } catch {
      sseClients.delete(res);
    }
  }
}

/** 重建 demo 索引；内容真的变了才推送，避免刷新风暴 */
async function rebuildIndex(reason) {
  if (building) {
    queued = true;
    return;
  }
  building = true;
  try {
    const result = await buildIndex({ log: false, demoDir });
    currentIndex = result.index;
    if (result.signature !== lastSignature) {
      lastSignature = result.signature;
      info(`索引重建 ${result.sets.filter((set) => !set.parent).length} 组 / ${result.sets.length} 分集 / ${result.total} 个 · ${reason}`);
      broadcast({ sets: result.sets, total: result.total, generatedAt: result.index.generatedAt, reason });
    }
  } catch (err) {
    fail(`索引重建失败 ${err.message}`);
  } finally {
    building = false;
    if (queued) {
      queued = false;
      setTimeout(() => rebuildIndex('queue'), 80);
    }
  }
}

/** 删掉几个文件后不用重扫：在内存索引里划掉，重算分集，写盘，推给页面 */
async function dropFromIndex(paths) {
  if (!currentIndex) return rebuildIndex('delete');

  const gone = new Set(paths);
  const items = currentIndex.items.filter((item) => !gone.has(`demo/${item.s}/${item.n}.${item.x}`));
  const index = indexFromItems(demoDir, items);

  currentIndex = index;
  lastSignature = signatureOf(index.sets);

  try {
    await writeIndex(demoDir, index);
  } catch (err) {
    warn(`索引写盘失败：${err.message}`);
  }

  info(`索引就地更新 ${index.sets.filter((set) => !set.parent).length} 组 / ${index.total} 个 · delete`);
  broadcast({ sets: index.sets, total: index.total, generatedAt: index.generatedAt, reason: 'delete' });
}

function scheduleRebuild(reason) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => rebuildIndex(reason), 500);
}

/** 盯着 demo/：拖进来的文件夹、丢进去的动画 / 图片都会触发重建 */
function watchDemo() {
  try {
    watch(demoDir, { recursive: true }, (_event, file) => {
      if (!file) {
        scheduleRebuild('watch');
        return;
      }
      const rel = String(file).replace(/\\/g, '/');
      if (rel.endsWith('manifest.json')) return; // 自己写出来的，别自激
      if (!MEDIA_EXT.test(rel)) return;
      scheduleRebuild('watch');
    });
    info(`监听 ${dim(demoDir)}`);
  } catch (err) {
    warn(`目录监听不可用 ${err.message}`);
  }
}

/** GET /api/events —— Server-Sent Events，索引变化时通知页面 */
function handleEvents(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
}

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000).unref();

const server = createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);

  if (req.method === 'POST' && pathname === '/api/collect') {
    await handleCollect(req, res);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/collect') {
    await handleCollectList(res);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/copy') {
    await handleCopyFile(req, res);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/uncollect') {
    await handleUncollect(req, res);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/delete') {
    await handleDelete(req, res);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    handleEvents(req, res);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/scan') {
    await rebuildIndex('manual');
    return json(res, 200, { ok: true });
  }

  if (pathname === '/' || pathname === '/main') return redirect(res, '/main/');

  // /demo/* 与 /collect/* 是虚拟挂载点，实际目录由 lottie.config.json 决定，可能在仓库外
  const mount = MOUNTS.find(([prefix]) => pathname.startsWith(prefix));
  let file;
  if (mount) {
    const [prefix, dir] = mount;
    file = normalize(join(dir, pathname.slice(prefix.length)));
    if (!file.startsWith(dir + sep)) return plain(res, 403, 'Forbidden');
  } else {
    file = normalize(join(root, pathname));
    if (!file.startsWith(root + sep)) return plain(res, 403, 'Forbidden');
  }

  let stat;
  try {
    stat = statSync(file);
  } catch {
    return plain(res, 404, '404 Not Found');
  }

  if (stat.isDirectory()) {
    if (!pathname.endsWith('/')) return redirect(res, `${pathname}/`);
    const index = join(file, 'index.html');
    try {
      stat = statSync(index);
      file = index;
    } catch {
      return plain(res, 404, '404 Not Found');
    }
  }

  // no-cache = 每次都用验证器问一句「变了没」，没变就 304 空跑
  // 没有 ETag 的话，滚出视口再滚回来的动画每次都要整份重下
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (matchesEtag(req.headers['if-none-match'], etag)) {
    res.writeHead(304, { etag, 'cache-control': 'no-cache' }).end();
    return;
  }

  res.writeHead(200, {
    'content-type': MIME[extname(file)] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-cache',
    etag,
    'last-modified': new Date(stat.mtimeMs).toUTCString(),
  });
  createReadStream(file).pipe(res);
});

const url = `http://localhost:${port}/main/`;

function openBrowser(target = url) {
  const cmd =
    process.platform === 'win32' ? `start "" "${target}"`
    : process.platform === 'darwin' ? `open "${target}"`
    : `xdg-open "${target}"`;
  exec(cmd, (err) => {
    if (err) warn(`无法自动打开浏览器，请手动访问 ${target}`);
  });
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    warn(`端口 ${port} 已被占用`);
    if (open) {
      info('服务似乎已经在运行，直接打开页面');
      openBrowser();
      setTimeout(() => process.exit(0), 300);
      return;
    }
    fail(`请先关闭占用该端口的程序，或换一个端口：node main/server.mjs ${port + 1}`);
    process.exit(1);
  }
  throw err;
});

server.listen(port, () => {
  banner('Lottie Preview', [
    `${dim('地址')}  ${url}`,
    `${dim('素材')}  ${demoDir}${config.custom.demo ? dim('  ← lottie.config.json') : dim('  (默认)')}`,
    `${dim('收藏')}  ${collectDir}${config.custom.collect ? dim('  ← lottie.config.json') : dim('  (默认)')}`,
    `${dim('进程')}  ${process.pid}`,
    `${dim('停止')}  关掉这个窗口（右上角 ×）`,
  ]);

  if (config.error) warn(config.error);
  if (config.notice) warn(config.notice);
  if (!existsSync(demoDir)) warn(`素材目录不存在：${demoDir}`);

  // 收藏目录可以以后才建，先建出来，页面一打开就是可用的
  mkdir(collectDir, { recursive: true }).catch((err) => warn(`收藏目录创建失败：${err.message}`));

  watchDemo();
  rebuildIndex('start');

  if (open) openBrowser();
});

/**
 * 优雅退出：Ctrl+C / 关窗口 / taskkill 都走这里，先把连接和 SSE 收干净再退。
 * 再按一次 Ctrl+C 直接硬退，别让用户对着不动的窗口干等。
 */
let closing = false;
function shutdown(how) {
  if (closing) process.exit(0);
  closing = true;
  warn(`正在停止（${how}）…`);
  try {
    server.close();
  } catch { /* 已经关了 */ }
  for (const client of sseClients) {
    try {
      client.end();
    } catch { /* 已经断了 */ }
  }
  setTimeout(() => process.exit(0), 200).unref();
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(signal, () => shutdown(signal));
}
process.on('SIGHUP', () => shutdown('窗口关闭'));

