#!/usr/bin/env node
/**
 * 扫描 demo/ 目录树，每个「有动画的文件夹」各生成一份 manifest.json；
 * 再汇总成 demo/manifest.json（分集索引）。
 *
 * 分集就是文件夹本身，支持多级：demo/Telegram-Sticker/Duck 也是一个分集，
 * 索引里的 dir 就是它的相对路径，parent 指向上一级。
 *
 * 既可以命令行跑：node main/tools/build-manifest.mjs
 * 也可以被 server.mjs 直接 import，在文件变动时自动重建。
 */
import { readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { basename, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const demoRoot = join(here, '..', '..', 'demo');

const prettify = (name) => name.charAt(0).toUpperCase() + name.slice(1);
const isAnimation = (f) => f.toLowerCase().endsWith('.json') && f !== 'manifest.json';

/** 解析一个目录里直接放着的动画 */
async function readAnimations(dir, abs) {
  let files = [];
  try {
    files = (await readdir(abs)).filter(isAnimation);
  } catch {
    return [];
  }

  const items = [];
  for (const file of files) {
    let data;
    try {
      data = JSON.parse(await readFile(join(abs, file), 'utf8'));
    } catch {
      console.warn(`[${dir}] 跳过无法解析的 JSON: ${file}`);
      continue;
    }
    if (!data || !data.layers) continue; // 只认真 Lottie，配置型 JSON 忽略

    const name = file.replace(/\.json$/i, '');
    const fr = data.fr || 60;
    const frames = Math.max(0, (data.op || 0) - (data.ip || 0));
    const size = (await stat(join(abs, file))).size;

    items.push({ n: name, w: data.w, h: data.h, fr, f: frames, d: +(frames / fr).toFixed(2), b: size });
  }

  items.sort((a, b) => a.n.localeCompare(b.n));
  return items;
}

/**
 * 递归扫一个目录（dir 为相对 demo 的路径，顶层传 ''）。
 * 返回 { dir, label, count, total, children }，整棵子树没有动画就返回 null。
 */
async function scan(dir) {
  const abs = dir ? join(demoRoot, dir) : demoRoot;

  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return null;
  }

  const items = await readAnimations(dir, abs);
  const label = dir ? prettify(basename(dir)) : 'demo';

  // 只有真的有动画才写这份清单，纯分组目录不落盘
  if (items.length) {
    await writeFile(join(abs, 'manifest.json'), JSON.stringify({ dir, label, count: items.length, items }), 'utf8');
  }

  const children = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = await scan(dir ? `${dir}/${entry.name}` : entry.name);
    if (child) children.push(child);
  }
  children.sort((a, b) => a.dir.localeCompare(b.dir));

  const total = items.length + children.reduce((n, c) => n + c.total, 0);
  if (!total) return null;

  return { dir, label, count: items.length, total, children };
}

/** 把树摊平成索引需要的列表，父在前子在后 */
function flatten(node, parent = '') {
  const { children = [], ...self } = node;
  return [{ ...self, parent }, ...children.flatMap((child) => flatten(child, self.dir))];
}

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

  if (log) {
    for (const set of sets) {
      if (!set.count) continue;
      const depth = set.dir.split('/').length - 1;
      const pad = `${'  '.repeat(depth)}${set.label}`;
      console.log(`${pad.padEnd(24)} ${String(set.count).padStart(4)} items${set.total > set.count ? `  (合计 ${set.total})` : ''}`);
    }
  }

  const total = sets.reduce((n, s) => n + s.count, 0);
  const index = { sets, total, generatedAt: new Date().toISOString() };
  await writeFile(join(demoRoot, 'manifest.json'), JSON.stringify(index), 'utf8');
  if (log) console.log(`demo/manifest.json → ${sets.filter((s) => !s.parent).length} 组 / ${sets.length} 个分集 / ${total} 个动画`);

  const signature = sets.map((s) => `${s.dir}:${s.count}`).join(',');
  return { sets, total, signature };
}

const isCli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isCli) await buildIndex();
