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
import { copyFile, mkdir, readdir, readFile, unlink, stat as statFile } from 'node:fs/promises';
import { exec, execFile } from 'node:child_process';
import { basename, extname, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildIndex } from './tools/build-manifest.mjs';
import { extOf, imageSize, isImage } from './lib/image-size.mjs';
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
  if (!rel || rel.includes('..')) return null;

  const cut = rel.indexOf('/');
  const base = ROOTS[rel.slice(0, cut)];
  const inside = rel.slice(cut + 1);
  if (!base || !inside || !MEDIA_EXT.test(inside)) return null;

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

/** GET /api/collect —— 收藏列表（带元信息，前端直接渲染） */
async function handleCollectList(res) {
  let files = [];
  try {
    files = await readdir(collectDir);
  } catch {
    return json(res, 200, { count: 0, items: [], root: collectDir });
  }

  const items = [];
  for (const name of files.filter((f) => MEDIA_EXT.test(f))) {
    const file = join(collectDir, name);
    const size = (await statFile(file)).size;
    const item = { n: name.replace(/\.[^.]+$/, ''), x: extOf(name), b: size };

    if (isImage(name)) {
      const { w, h } = imageSize(await readFile(file), item.x);
      items.push({ ...item, t: 'image', w, h });
      continue;
    }

    let data = {};
    try {
      data = JSON.parse(await readFile(file, 'utf8'));
    } catch { /* 坏文件仍列出，交给前端报错 */ }
    const fr = data.fr || 60;
    const frames = Math.max(0, (data.op || 0) - (data.ip || 0));
    items.push({
      ...item,
      t: 'lottie',
      w: data.w || 0,
      h: data.h || 0,
      fr,
      f: frames,
      d: +(frames / fr).toFixed(2),
    });
  }

  items.sort((a, b) => a.n.localeCompare(b.n));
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

  const deleted = [];
  const failed = [];
  for (const raw of list) {
    const target = resolveInside(raw);
    if (!target) {
      failed.push({ path: raw, error: 'invalid path' });
      continue;
    }
    try {
      await unlink(target);
      deleted.push(raw);
    } catch {
      failed.push({ path: raw, error: 'not found' });
    }
  }

  if (deleted.length) ok(`删除 ${deleted.length > 1 ? `${deleted.length} 个文件` : deleted[0]}`);
  if (failed.length) warn(`${failed.length} 个没删掉`);

  // demo 里的文件由监听自动重建索引；这里立刻重建一次，页面不用等
  if (deleted.some((path) => path.startsWith('demo/'))) await rebuildIndex('delete');

  return json(res, deleted.length ? 200 : 404, { ok: deleted.length > 0, deleted, failed });
}

/* ── 索引自动重建 + 实时推送 ───────────────────────────────── */

let building = false;
let queued = false;
let debounceTimer = null;
let lastSignature = '';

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
    if (result.signature !== lastSignature) {
      lastSignature = result.signature;
      info(`索引重建 ${result.sets.filter((set) => !set.parent).length} 组 / ${result.sets.length} 分集 / ${result.total} 个 · ${reason}`);
      broadcast({ sets: result.sets, total: result.total, reason });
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

  res.writeHead(200, {
    'content-type': MIME[extname(file)] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-cache',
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
    `${dim('停止')}  Ctrl+C`,
  ]);

  if (config.error) warn(config.error);
  if (!existsSync(demoDir)) warn(`素材目录不存在：${demoDir}`);

  // 收藏目录可以以后才建，先建出来，页面一打开就是可用的
  mkdir(collectDir, { recursive: true }).catch((err) => warn(`收藏目录创建失败：${err.message}`));

  watchDemo();
  rebuildIndex('start');

  if (open) openBrowser();
});
