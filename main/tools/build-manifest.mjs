#!/usr/bin/env node
/**
 * 扫描素材目录，只写一份 manifest.json —— 分集和动画都在里面。
 * 目录由 lottie.config.json 决定，默认是仓库里的 demo/。
 *
 * 分集就是文件夹本身，支持多级：demo/Telegram-Sticker/Duck 也是一个分集，
 * 索引里的 dir 就是它的相对路径，parent 指向上一级。
 *
 * 只读不删：除了写自己那份 manifest.json，别的文件一概不碰。
 *
 * 既可以命令行跑：node main/tools/build-manifest.mjs
 * 也可以被 server.mjs 直接 import，在文件变动时自动重建。
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extOf, imageSize, isImage } from '../lib/image-size.mjs';
import { loadConfig } from '../lib/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..', '..');
const defaultDemoRoot = join(projectRoot, 'demo');

const prettify = (name) => name.charAt(0).toUpperCase() + name.slice(1);
const isAnimation = (f) => f.toLowerCase().endsWith('.json') && f !== 'manifest.json';
const isMedia = (f) => isAnimation(f) || isImage(f);
/** . 开头的是隐藏目录、回收站一类，跳过 */
const isVisibleDir = (entry) => entry.isDirectory() && !entry.name.startsWith('.');

/** 解析一个目录里直接放着的动画与图片 */
async function readMedia(dir, abs) {
  let files = [];
  try {
    files = (await readdir(abs)).filter(isMedia);
  } catch {
    return [];
  }

  const items = [];
  for (const file of files) {
    const name = file.replace(/\.[^.]+$/, '');
    const ext = extOf(file);

    if (isImage(file)) {
      // SVG / PNG / JPG：尺寸从文件头拿，没有帧的概念
      const buf = await readFile(join(abs, file));
      const { w, h } = imageSize(buf, ext);
      items.push({ s: dir, n: name, x: ext, t: 'image', w, h, b: buf.length });
      continue;
    }

    let data;
    try {
      data = JSON.parse(await readFile(join(abs, file), 'utf8'));
    } catch {
      console.warn(`[${dir}] 跳过无法解析的 JSON: ${file}`);
      continue;
    }
    if (!data || !data.layers) continue; // 只认真 Lottie，配置型 JSON 忽略

    const fr = data.fr || 60;
    const frames = Math.max(0, (data.op || 0) - (data.ip || 0));
    const size = (await stat(join(abs, file))).size;

    items.push({ s: dir, n: name, x: 'json', t: 'lottie', w: data.w, h: data.h, fr, f: frames, d: +(frames / fr).toFixed(2), b: size });
  }

  items.sort((a, b) => a.n.localeCompare(b.n));
  return items;
}

/**
 * 递归扫一个目录（dir 为相对素材根的路径，顶层传 ''）。
 * 返回 { dir, label, count, total, children, items }，整棵子树没有动画就返回 null。
 */
async function scan(base, dir) {
  const abs = dir ? join(base, dir) : base;

  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return null;
  }

  const items = await readMedia(dir, abs);
  const children = [];
  for (const entry of entries) {
    if (!isVisibleDir(entry)) continue;
    const child = await scan(base, dir ? `${dir}/${entry.name}` : entry.name);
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

/**
 * 重建整个索引。
 * @param {{log?: boolean, demoDir?: string}} options
 * @returns {Promise<{sets: Array<{dir:string,label:string,parent:string,count:number,total:number}>, total: number, signature: string, root: string}>}
 */
export async function buildIndex({ log = true, demoDir } = {}) {
  const base = demoDir || defaultDemoRoot;
  if (!existsSync(base)) throw new Error(`素材目录不存在：${base}`);

  const nodes = [];
  const entries = await readdir(base, { withFileTypes: true });
  for (const entry of entries) {
    if (!isVisibleDir(entry)) continue;
    const node = await scan(base, entry.name);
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
  await writeFile(join(base, 'manifest.json'), JSON.stringify(index), 'utf8');
  if (log) console.log(`${join(base, 'manifest.json')} → ${sets.filter((s) => !s.parent).length} 组 / ${sets.length} 个分集 / ${total} 个动画`);

  const signature = sets.map((s) => `${s.dir}:${s.count}`).join(',');
  return { sets, total, signature, root: base };
}

const isCli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isCli) {
  const { demoDir, error } = loadConfig(projectRoot);
  if (error) console.warn(error);
  await buildIndex({ demoDir });
}
