#!/usr/bin/env node
/**
 * 扫描 demo/ 目录树，只写一份 demo/manifest.json —— 分集和动画都在里面，
 * 不再往各个动画文件夹里塞清单文件。
 *
 * 分集就是文件夹本身，支持多级：demo/Telegram-Sticker/Duck 也是一个分集，
 * 索引里的 dir 就是它的相对路径，parent 指向上一级。
 *
 * 迁移：旧版本在每个分集目录里也写过 manifest.json，这里顺手清掉
 * （只认自己写的那种：带 dir 与 items 字段），动画文件一个都不碰。
 *
 * 既可以命令行跑：node main/tools/build-manifest.mjs
 * 也可以被 server.mjs 直接 import，在文件变动时自动重建。
 */
import { readdir, readFile, writeFile, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extOf, imageSize, isImage } from '../lib/image-size.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const demoRoot = join(here, '..', '..', 'demo');

const prettify = (name) => name.charAt(0).toUpperCase() + name.slice(1);
const isAnimation = (f) => f.toLowerCase().endsWith('.json') && f !== 'manifest.json';
const isMedia = (f) => isAnimation(f) || isImage(f);

let dropped = 0;

/** 清掉旧版塞在分集目录里的清单；认不出来的 manifest.json 原样留着 */
async function dropLegacyManifest(abs, entries) {
  if (!entries.some((entry) => entry.isFile() && entry.name === 'manifest.json')) return;
  try {
    const data = JSON.parse(await readFile(join(abs, 'manifest.json'), 'utf8'));
    if (typeof data?.dir !== 'string' || !Array.isArray(data.items)) return;
    await unlink(join(abs, 'manifest.json'));
    dropped += 1;
  } catch {
    /* 读不了就别动 */
  }
}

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
 * 递归扫一个目录（dir 为相对 demo 的路径，顶层传 ''）。
 * 返回 { dir, label, count, total, children, items }，整棵子树没有动画就返回 null。
 */
async function scan(dir) {
  const abs = dir ? join(demoRoot, dir) : demoRoot;

  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return null;
  }

  if (dir) await dropLegacyManifest(abs, entries);

  const items = await readMedia(dir, abs);
  const children = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = await scan(dir ? `${dir}/${entry.name}` : entry.name);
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
 * 重建整个 demo 索引。
 * @param {{log?: boolean}} options
 * @returns {Promise<{sets: Array<{dir:string,label:string,parent:string,count:number,total:number}>, total: number, signature: string}>}
 */
export async function buildIndex({ log = true } = {}) {
  const nodes = [];
  const entries = await readdir(demoRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const node = await scan(entry.name);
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
    if (dropped) console.log(`清掉 ${dropped} 份旧分集清单（demo/*/manifest.json）`);
  }

  const index = { sets, items, total, generatedAt: new Date().toISOString() };
  await writeFile(join(demoRoot, 'manifest.json'), JSON.stringify(index), 'utf8');
  if (log) console.log(`demo/manifest.json → ${sets.filter((s) => !s.parent).length} 组 / ${sets.length} 个分集 / ${total} 个动画`);

  const signature = sets.map((s) => `${s.dir}:${s.count}`).join(',');
  return { sets, total, signature };
}

const isCli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isCli) await buildIndex();
