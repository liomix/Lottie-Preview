/**
 * logger.mjs
 * 统一的 `[INFO] 消息` 输出。颜色在支持 ANSI 的终端里自动开启，
 * 可用 NO_COLOR=1 或 --no-color 关掉。
 */

const COLOR = {
  INFO: 36, // 青
  OK: 32, // 绿
  WARN: 33, // 黄
  ERROR: 31, // 红
  DEBUG: 90, // 灰
  ACCENT: 96, // 亮青
  DIM: 90,
};

const enabled =
  !process.argv.includes('--no-color') &&
  process.env.NO_COLOR == null &&
  (process.stdout.isTTY || process.env.FORCE_COLOR === '1');

const paint = (code, text) => (enabled ? `\u001b[${code}m${text}\u001b[0m` : text);

export function log(level, message) {
  console.log(`${paint(COLOR[level] ?? 37, `[${level}]`)} ${message}`);
}

export const info = (m) => log('INFO', m);
export const ok = (m) => log('OK', m);
export const warn = (m) => log('WARN', m);
export const fail = (m) => log('ERROR', m);
export const debug = (m) => log('DEBUG', m);

export const accent = (t) => paint(COLOR.ACCENT, t);
export const green = (t) => paint(COLOR.OK, t);
export const dim = (t) => paint(COLOR.DIM, t);

/** 标题卡片：左侧竖线 + 标题 + 若干行说明 */
export function banner(title, lines = []) {
  const width = Math.max(title.length, ...lines.map((l) => visibleLength(l))) + 2;
  const bar = paint(COLOR.DIM, '│');
  console.log('');
  console.log(`  ${paint(COLOR.ACCENT, '┌' + '─'.repeat(width) + '┐')}`);
  console.log(`  ${bar} ${paint(COLOR.ACCENT, title)}${' '.repeat(width - visibleLength(title) - 2)} ${bar}`);
  if (lines.length) console.log(`  ${bar}${' '.repeat(width)} ${bar}`);
  for (const line of lines) {
    console.log(`  ${bar} ${line}${' '.repeat(width - visibleLength(line) - 2)} ${bar}`);
  }
  console.log(`  ${paint(COLOR.DIM, '└' + '─'.repeat(width) + '┘')}`);
  console.log('');
}

/** 去掉 ANSI 转义后计算显示宽度（中文按 2 格算） */
export function visibleLength(text) {
  const plain = String(text).replace(/\u001b\[[0-9;]*m/g, '');
  let width = 0;
  for (const ch of plain) {
    width += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1;
  }
  return width;
}
