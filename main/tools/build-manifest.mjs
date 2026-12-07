#!/usr/bin/env node
/**
 * 扫描 demo/ 下每个文件夹，各生成一份 manifest.json；
 * 再汇总成 demo/manifest.json（分集索引）。
 *
 * 分集就是文件夹本身，不再做二次归类。
 *
 * 既可以命令行跑：node main/tools/build-manifest.mjs
 * 也可以被 server.mjs 直接 import，在文件变动时自动重建。
 */
import { readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const demoRoot = join(here, '..', '..', 'demo');

const prettify = (dir) => dir.charAt(0).toUpperCase() + dir.slice(1);
const isAnimation = (f) => f.toLowerCase().endsWith('.json') && f !== 'manifest.json';

/** 生成单个分集的索引 */
async function buildSet(dir, label, log) {
  const root = join(demoRoot, dir);
  let files = [];
  try {
    files = (await readdir(root)).filter(isAnimation);
  } catch {
    return null;
  }

  const items = [];
  for (const file of files) {
    let data;
    try {
      data = JSON.parse(await readFile(join(root, file), 'utf8'));
    } catch {
      if (log) console.warn(`[${dir}] 跳过无法解析的 JSON: ${file}`);
      continue;
    }
    if (!data || !data.layers) continue; // 只认真 Lottie，配置型 JSON 忽略

    const name = file.replace(/\.json$/i, '');
    const fr = data.fr || 60;
    const frames = Math.max(0, (data.op || 0) - (data.ip || 0));
    const size = (await stat(join(root, file))).size;

    items.push({ n: name, w: data.w, h: data.h, fr, f: frames, d: +(frames / fr).toFixed(2), b: size });
  }

  if (!items.length) return null;

  items.sort((a, b) => a.n.localeCompare(b.n));

  const manifest = { dir, label, count: items.length, items };
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest), 'utf8');
  if (log) console.log(`${dir.padEnd(10)} ${String(items.length).padStart(4)} items  (${label})`);
  return { dir, label, count: items.length };
}

/**
 * 重建整个 demo 索引。
 * @param {{log?: boolean}} options
 * @returns {Promise<{sets: Array<{dir:string,label:string,count:number}>, total: number, signature: string}>}
 */
export async function buildIndex({ log = true } = {}) {
  const entries = await readdir(demoRoot, { withFileTypes: true });
  const sets = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const set = await buildSet(entry.name, prettify(entry.name), log);
    if (set) sets.push(set);
  }

  sets.sort((a, b) => a.dir.localeCompare(b.dir));
  const total = sets.reduce((n, s) => n + s.count, 0);
  const index = { sets, total, generatedAt: new Date().toISOString() };
  await writeFile(join(demoRoot, 'manifest.json'), JSON.stringify(index), 'utf8');
  if (log) console.log(`demo/manifest.json → ${sets.length} sets / ${total} animations`);

  const signature = sets.map((s) => `${s.dir}:${s.count}`).join(',');
  return { sets, total, signature };
}

const isCli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isCli) await buildIndex();
