#!/usr/bin/env node
/**
 * 扫描素材目录，只写一份 manifest.json —— 分集和动画都在里面。
 * 目录由 lottie.config.json 决定，默认是仓库里的 demo/。
 *
 * 分集就是文件夹本身，支持多级：demo/Telegram-Sticker/Duck 也是一个分集，
 * 索引里的 dir 就是它的相对路径，parent 指向上一级。
 *
 * 只读不删：除了写自己那份 manifest.json 与 .cache/scan.json，别的文件一概不碰。
 *
 * 扫描是增量的：每个文件的元信息按「大小 + 修改时间」缓存在 .cache/scan.json，
 * 没变过的文件不再重新解析 —— 两千个动画从三秒多降到一两百毫秒。
 *
 * 既可以命令行跑：node main/tools/build-manifest.mjs [--fresh]
 * 也可以被 server.mjs 直接 import，在文件变动时自动重建。
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extOf, imageSize, isImage } from '../lib/image-size.mjs';
import { loadConfig } from '../lib/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..');
const defaultDemoRoot = join(projectRoot, 'demo');
const cacheFile = join(projectRoot, '.cache', 'scan.json');

const prettify = (name) => name.charAt(0).toUpperCase() + name.slice(1);
const isAnimation = (f) => f.toLowerCase().endsWith('.json') && f !== 'manifest.json';
const isMedia = (f) => isAnimation(f) || isImage(f);
/** . 开头的是隐藏目录、回收站一类，跳过 */
const isVisibleDir = (entry) => entry.isDirectory() && !entry.name.startsWith('.');

/** 读盘会排队，但排队太整齐就慢了：固定几个并发跑满 SSD 就够 */
const CONCURRENCY = 24;

/** 固定并发地过一遍列表，结果按原顺序返回 */
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/* ── 增量扫描缓存 ──────────────────────────────────────────── */

/** 缓存只对同一个素材根有效，换个目录就当没有 */
async function loadCache(root) {
  try {
    const data = JSON.parse(await readFile(cacheFile, 'utf8'));
    return data && data.root === root && data.entries ? data.entries : {};
  } catch {
    return {};
  }
}

async function saveCache(root, entries) {
  try {
    await mkdir(dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, JSON.stringify({ root, entries }), 'utf8');
  } catch {
    /* 缓存写不进去不影响正确性，只是下次慢一点 */
  }
}

export async function clearCache() {
  try {
    await unlink(cacheFile);
  } catch {
    /* 本来就没有 */
  }
}

/** 一个文件的元信息：图片读文件头，Lottie 只取用得到的几个字段 */
export async function readMeta(full, file) {
  const size = (await stat(full)).size;

  if (isImage(file)) {
    const buf = await readFile(full);
    const { w, h } = imageSize(buf, extOf(file));
    return { t: 'image', w, h, b: size };
  }

  let data;
  try {
    data = JSON.parse(await readFile(full, 'utf8'));
  } catch {
    console.warn(`跳过无法解析的 JSON: ${full}`);
    return null;
  }
  if (!data || !data.layers) return null; // 只认真 Lottie，配置型 JSON 忽略

  const fr = data.fr || 60;
  const frames = Math.max(0, (data.op || 0) - (data.ip || 0));
  return { t: 'lottie', w: data.w, h: data.h, fr, f: frames, d: +(frames / fr).toFixed(2), b: size };
}

/** 解析一个目录里直接放着的动画与图片；见过且没变的文件直接取缓存 */
async function readMedia(dir, abs, cache, seen) {
  let files = [];
  try {
    files = (await readdir(abs)).filter(isMedia);
  } catch {
    return [];
  }

  const items = await mapLimit(files, CONCURRENCY, async (file) => {
    const full = join(abs, file);
    const rel = dir ? `${dir}/${file}` : file;

    let info;
    try {
      info = await stat(full);
    } catch {
      return null; // 扫描途中被删掉了
    }

    const hit = cache[rel];
    const meta = hit && hit.z === info.size && hit.m === info.mtimeMs ? hit.meta : await readMeta(full, file);
    seen[rel] = { z: info.size, m: info.mtimeMs, meta };

    if (!meta) return null;
    return { s: dir, n: file.replace(/\.[^.]+$/, ''), x: extOf(file), ...meta };
  });

  return items.filter(Boolean).sort((a, b) => a.n.localeCompare(b.n));
}

/**
 * 递归扫一个目录（dir 为相对素材根的路径，顶层传 ''）。
 * 返回 { dir, label, count, total, children, items }，整棵子树没有动画就返回 null。
 */
async function scan(base, dir, cache, seen) {
  const abs = dir ? join(base, dir) : base;

  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return null;
  }

  const items = await readMedia(dir, abs, cache, seen);
  const children = [];
  for (const entry of entries) {
    if (!isVisibleDir(entry)) continue;
    const child = await scan(base, dir ? `${dir}/${entry.name}` : entry.name, cache, seen);
    if (child) children.push(child);
  }
  children.sort((a, b) => a.dir.localeCompare(b.dir));

  const total = items.length + children.reduce((n, child) => n + child.total, 0);
  if (!total) return null;

  return { dir, label: dir ? prettify(basename(dir)) : 'demo', count: items.length, total, children, items };
}

/** 摊平成索引用的分集列表，父在前子在后 */
function flatten(node, parent = '') {
  const { children = [], items, ...self } = node;
  return [{ ...self, parent }, ...children.flatMap((child) => flatten(child, self.dir))];
}

/** 按分集顺序把动画排好：父级自己的在前，子级的接在后面 */
const collectItems = (node) => [...node.items, ...node.children.flatMap(collectItems)];

/** 索引签名：分集与各自的直接数量，用来判断「真的变了没有」 */
export const signatureOf = (sets) => sets.map((set) => `${set.dir}:${set.count}`).join(',');

/**
 * 只凭 items 还原分集树 —— 删除文件后不必重扫磁盘，直接算新的 count / total。
 * 顺序与整库扫描一致：同级按目录名排序，父在前子在后。
 */
export function setsFromItems(items) {
  const direct = new Map();
  const total = new Map();

  for (const item of items) {
    const parts = item.s.split('/');
    direct.set(item.s, (direct.get(item.s) || 0) + 1);
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      total.set(dir, (total.get(dir) || 0) + 1);
    }
  }

  const root = { children: [] };
  const nodes = new Map();
  for (const dir of [...total.keys()].sort()) {
    const cut = dir.lastIndexOf('/');
    const node = {
      dir,
      label: prettify(basename(dir)),
      parent: cut < 0 ? '' : dir.slice(0, cut),
      count: direct.get(dir) || 0,
      total: total.get(dir),
      children: [],
    };
    nodes.set(dir, node);
    (node.parent ? nodes.get(node.parent).children : root.children).push(node);
  }

  return root.children.flatMap((node) => flatten(node));
}

/** 把 items 包成一份完整索引 */
export function indexFromItems(root, items) {
  return {
    root,
    sets: setsFromItems(items),
    items,
    total: items.length,
    generatedAt: new Date().toISOString(),
  };
}

/** 写盘：索引永远只有这一份，就在素材目录里 */
export async function writeIndex(base, index) {
  await writeFile(join(base, 'manifest.json'), JSON.stringify(index), 'utf8');
  return join(base, 'manifest.json');
}

/**
 * 重建整个索引。
 * @param {{log?: boolean, demoDir?: string, fresh?: boolean}} options
 * @returns {Promise<{sets: object[], items: object[], total: number, signature: string, root: string, index: object}>}
 */
export async function buildIndex({ log = true, demoDir, fresh = false } = {}) {
  const base = demoDir || defaultDemoRoot;
  if (!existsSync(base)) throw new Error(`素材目录不存在：${base}`);

  const cache = fresh ? {} : await loadCache(base);
  const seen = {};

  const nodes = [];
  const entries = await readdir(base, { withFileTypes: true });
  for (const entry of entries) {
    if (!isVisibleDir(entry)) continue;
    const node = await scan(base, entry.name, cache, seen);
    if (node) nodes.push(node);
  }
  nodes.sort((a, b) => a.dir.localeCompare(b.dir));

  const sets = nodes.flatMap((node) => flatten(node));
  const items = nodes.flatMap(collectItems);
  const total = items.length;

  if (log) {
    for (const set of sets) {
      if (!set.count) continue;
      const pad = `${'  '.repeat(set.dir.split('/').length - 1)}${set.label}`;
      console.log(`${pad.padEnd(24)} ${String(set.count).padStart(4)} items${set.total > set.count ? `  (合计 ${set.total})` : ''}`);
    }
  }

  // root 让前端能还原磁盘上的绝对路径（复制到剪贴板、删除确认时展示）
  const index = { root: base, sets, items, total, generatedAt: new Date().toISOString() };
  const file = await writeIndex(base, index);
  if (log) console.log(`${file} → ${sets.filter((s) => !s.parent).length} 组 / ${sets.length} 个分集 / ${total} 个动画`);

  await saveCache(base, seen);
  return { sets, items, total, signature: signatureOf(sets), root: base, index };
}

const isCli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isCli) {
  const { demoDir, error } = loadConfig(projectRoot);
  if (error) console.warn(error);
  if (process.argv.includes('--fresh')) await clearCache();
  await buildIndex({ demoDir, fresh: process.argv.includes('--fresh') });
}
