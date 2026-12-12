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

  if (exists) {
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) || {};
    } catch (err) {
      error = `${CONFIG_NAME} 解析失败，全部改用默认目录：${err.message}`;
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
    demoDir: demo.dir,
    collectDir: collect.dir,
    custom: { demo: demo.custom, collect: collect.custom },
  };
}
