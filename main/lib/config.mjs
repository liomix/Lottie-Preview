/**
 * config.mjs
 * lottie.config.json 只干一件事：告诉服务端素材放在哪儿。
 *
 *   { "demo": "D:/素材库/A-demo", "collect": "D:/素材库/A-collect" }
 *
 * 绝对路径直接用，相对路径按项目根解析，`~` 指用户目录。
 * 不写、写空或写错，就用仓库里的 demo/ 与 main/collect/。
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const CONFIG_NAME = 'lottie.config.json';

/** 默认目录跟着仓库走 */
const DEFAULTS = { demo: 'demo', collect: join('main', 'collect') };

/** 只展开开头的 ~，别动路径中间本来就有的字符 */
const expand = (value) => value.replace(/^~(?=$|[\\/])/, homedir());

/**
 * @param {string} root 项目根
 * @returns {{
 *   file: string, exists: boolean, error: string,
 *   demoDir: string, collectDir: string,
 *   custom: { demo: boolean, collect: boolean }
 * }}
 */
export function loadConfig(root) {
  const file = join(root, CONFIG_NAME);
  const exists = existsSync(file);
  let raw = {};
  let error = '';
  let notice = '';

  if (exists) {
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); // 记事本爱加 BOM
    try {
      raw = JSON.parse(text) || {};
    } catch (err) {
      // Windows 路径直接粘进 JSON 会踩这个坑："D:\AAA\素材库" 里的 \A 是非法转义。
      // 把不是合法转义的反斜杠当分隔符处理，能救回来的就别让用户白折腾。
      const repaired = text.replace(/\\(?!["\\/bfnrtu])/g, '/');
      try {
        if (repaired === text) throw err;
        raw = JSON.parse(repaired) || {};
        notice = `${CONFIG_NAME} 里的反斜杠没转义（JSON 要 \\\\ 或 /），已按 / 解析；建议直接写成 "D:/AAA/素材库/A-demo"`;
      } catch {
        error = `${CONFIG_NAME} 解析失败，全部改用默认目录：${err.message}`;
      }
    }
  }

  /** 没写、写空、写错类型，一律退回默认值 */
  const pick = (key) => {
    const value = typeof raw[key] === 'string' ? raw[key].trim() : '';
    return { dir: resolve(root, value ? expand(value) : DEFAULTS[key]), custom: Boolean(value) };
  };

  const demo = pick('demo');
  const collect = pick('collect');

  return {
    file,
    exists,
    error,
    notice,
    demoDir: demo.dir,
    collectDir: collect.dir,
    custom: { demo: demo.custom, collect: collect.custom },
  };
}
