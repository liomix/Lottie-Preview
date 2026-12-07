#!/usr/bin/env node
/**
 * cli.mjs —— 启动菜单
 *
 *   node main/cli.mjs               打开菜单
 *   node main/cli.mjs --start       直接启动服务
 *   node main/cli.mjs --register    注册 lp 快捷指令
 *   node main/cli.mjs --rebuild     重建索引
 *   node main/cli.mjs --status      查看状态
 */
import { spawn, execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'node:net';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { buildIndex } from './tools/build-manifest.mjs';
import { accent, green, dim, info, ok, warn, fail, visibleLength } from './lib/logger.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const PORT = 4173;
const URL_APP = `http://localhost:${PORT}/main/`;
const DEMO_DIR = join(root, 'demo');
const COLLECT_DIR = join(root, 'main', 'collect');
const BIN_DIR = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'LottiePreview', 'bin');
const LP_CMD = join(BIN_DIR, 'lp.cmd');

const execFileAsync = promisify(execFile);
const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);

/* ── 状态 ─────────────────────────────────────────────────────── */

function readCounts() {
  try {
    const index = JSON.parse(readFileSync(join(DEMO_DIR, 'manifest.json'), 'utf8'));
    return { sets: index.sets?.length ?? 0, total: index.total ?? 0 };
  } catch {
    return { sets: 0, total: 0 };
  }
}

function isPortBusy() {
  return new Promise((resolve) => {
    const socket = createConnection({ port: PORT, host: '127.0.0.1' });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(400);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

let registered = false;

const inCurrentPath = () => (process.env.PATH || '').toLowerCase().includes(BIN_DIR.toLowerCase());

/** lp 是否已注册：文件在，且用户 PATH（持久值）包含所在目录 */
async function detectRegistered() {
  if (!existsSync(LP_CMD)) return false;
  if ((process.env.PATH || '').toLowerCase().includes(BIN_DIR.toLowerCase())) return true;
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        "if (([Environment]::GetEnvironmentVariable('Path','User') -split ';') -contains $env:LP_BIN) { 'yes' } else { 'no' }"],
      { env: { ...process.env, LP_BIN: BIN_DIR }, timeout: 15000, windowsHide: true }
    );
    return stdout.includes('yes');
  } catch {
    return false;
  }
}

/* ── 动作 ─────────────────────────────────────────────────────── */

function openBrowser(target = URL_APP) {
  const cmd =
    process.platform === 'win32' ? `start "" "${target}"`
    : process.platform === 'darwin' ? `open "${target}"`
    : `xdg-open "${target}"`;
  execFile(process.platform === 'win32' ? 'cmd' : 'sh', process.platform === 'win32' ? ['/c', cmd] : ['-c', cmd], () => {});
}

async function startServer() {
  if (await isPortBusy()) {
    warn(`服务已在运行 ${dim(URL_APP)}`);
    openBrowser();
    info('已为你打开页面');
    return;
  }

  info('正在启动 Lottie 预览服务…');
  const child = spawn(process.execPath, [join(here, 'server.mjs'), '--open'], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
}

async function registerShortcut() {
  mkdirSync(BIN_DIR, { recursive: true });

  const server = join(here, 'server.mjs');
  // 三种终端都能命中：cmd/PowerShell 走 .cmd，PowerShell 可直接跑 .ps1，Git Bash 走无扩展名脚本
  writeFileSync(LP_CMD, `@echo off\r\nnode "${server}" --open %*\r\n`, 'utf8');
  writeFileSync(join(BIN_DIR, 'lp.ps1'), `node "${server}" --open @args\n`, 'utf8');
  const sh = join(BIN_DIR, 'lp');
  writeFileSync(sh, `#!/bin/sh\nexec node "${server.replace(/\\/g, '/')}" --open "$@"\n`, 'utf8');
  try {
    chmodSync(sh, 0o755);
  } catch { /* Windows 上 chmod 可能无效，忽略 */ }
  info(`已写入 ${dim(BIN_DIR)}`);

  registered = await detectRegistered();
  if (registered) {
    ok('lp 已经在用户 PATH 里');
  } else {
    const script = [
      '$dir = $env:LP_BIN',
      "$old = [Environment]::GetEnvironmentVariable('Path','User')",
      "if ([string]::IsNullOrEmpty($old)) { $old = '' }",
      "$parts = @($old -split ';' | Where-Object { $_ -ne '' })",
      "if ($parts -contains $dir) { 'exists'; exit 0 }",
      "$new = (@($parts) + $dir) -join ';'",
      "[Environment]::SetEnvironmentVariable('Path', $new, 'User')",
      "'added'",
    ].join('; ');

    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { env: { ...process.env, LP_BIN: BIN_DIR }, timeout: 15000, windowsHide: true }
      );
      registered = true;
      ok(stdout.includes('added') ? '已加入用户 PATH' : 'lp 已存在于用户 PATH');
    } catch (err) {
      warn(`自动写入 PATH 失败：${String(err.message).split('\n')[0]}`);
      info(`请手动把 ${dim(BIN_DIR)} 加入 PATH`);
    }
  }

  // 通知资源管理器环境变量变了，新开的窗口才能拿到（失败不影响使用）
  broadcastEnv();
  process.env.PATH = `${process.env.PATH};${BIN_DIR}`;

  info(`当前终端已有 PATH 的，直接输入 ${accent('lp')} 即可`);
  info(`当前终端是旧环境的话，先跑一次：${dim(`"${LP_CMD}"`)}`);
  info('或者关掉这个窗口，重新开一个终端再输入 lp');
}

/** 广播 WM_SETTINGCHANGE，让之后新开的终端拿到新 PATH */
function broadcastEnv() {
  if (process.platform !== 'win32') return;
  const ps = [
    "$sig = '[DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'",
    'Add-Type -Namespace Win32 -Name Native -MemberDefinition $sig -ErrorAction Stop',
    '$r = [UIntPtr]::Zero',
    '[void][Win32.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, "Environment", 2, 1000, [ref]$r)',
    "'done'",
  ].join('; ');
  execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    timeout: 10000,
    windowsHide: true,
  }).catch(() => { /* 没有权限或环境不支持，静默跳过 */ });
}

async function rebuild() {
  const info2 = await buildIndex({ log: false });
  ok(`索引重建完成：${info2.sets.length} 组 / ${info2.total} 个`);
}

function openFolder(target) {
  const full = join(root, target);
  if (!existsSync(full)) {
    warn(`目录不存在：${full}`);
    return;
  }
  const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  execFile(cmd, [full], () => {});
  info(`已打开 ${dim(full)}`);
}

/* ── 菜单 ─────────────────────────────────────────────────────── */

const items = [
  { label: '启动预览服务', hint: '启动服务并打开浏览器', run: startServer },
  { label: '注册 lp 快捷指令', hint: '之后任意终端输入 lp 即可', run: registerShortcut },
  { label: '重建动画索引', hint: '扫描 demo/ 下的文件夹', run: rebuild },
  { label: '打开 demo 文件夹', run: () => openFolder('demo') },
  { label: '打开收藏夹', run: () => openFolder('main/collect') },
  { label: '退出', run: null },
];

const INTERACTIVE = Boolean((process.stdin.isTTY && process.stdout.isTTY) || process.env.LP_TTY === '1');

let cursor = 0;
let busy = false;
let awaitingReturn = false;
let painted = 0;
let serviceUp = false;
let counts = { sets: 0, total: 0 };

const pad = (text, width) => text + ' '.repeat(Math.max(0, width - visibleLength(text)));

function frame() {
  if (!INTERACTIVE) return;
  const width = 52;
  const lines = [];
  const rule = dim('─'.repeat(width));

  const status = serviceUp ? `${green('运行中')} ${dim(URL_APP)}` : dim('未启动');
  lines.push('');
  lines.push(`  ${accent('Lottie Preview')}  ${dim('本地动画预览台')}`);
  lines.push(`  ${rule}`);
  lines.push(`  ${dim('服务')}  ${status}`);
  lines.push(`  ${dim('动画')}  ${counts.sets} 组 · ${counts.total} 个`);
  lines.push(`  ${dim('快捷')}  ${
    !registered ? dim('lp 未注册')
    : inCurrentPath() ? green('lp 已注册')
    : `${green('lp 已注册')} ${dim('（当前终端还是旧环境）')}`
  }`);
  lines.push(`  ${rule}`);

  items.forEach((item, i) => {
    const active = i === cursor;
    const marker = active ? accent('❯') : ' ';
    const label = active ? accent(item.label) : item.label;
    const hint = item.hint ? dim(`  ${item.hint}`) : '';
    lines.push(`  ${marker} ${dim(String(i + 1))}  ${pad(label, 16)}${hint}`);
  });

  lines.push(`  ${rule}`);
  lines.push(`  ${dim('↑↓ 选择 · Enter 执行 · 数字直选 · q 退出')}`);
  lines.push('');

  if (painted) process.stdout.write(`\u001b[${painted}A`);
  for (const line of lines) process.stdout.write(`\u001b[2K${line}\n`);
  painted = lines.length;
}

function clearScreen() {
  process.stdout.write('\u001b[2J\u001b[3J\u001b[H');
  painted = 0;
}

function clearMenu() {
  if (painted) process.stdout.write(`\u001b[${painted}A\u001b[J`);
  painted = 0;
}

function ask(text) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`  ${text} `, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function runItem(index) {
  const item = items[index];
  if (!item) return;
  if (!item.run) {
    clearMenu();
    process.exit(0);
  }

  busy = true;
  clearMenu();
  try {
    await item.run();
  } catch (err) {
    fail(String(err && err.message ? err.message : err));
  }
  busy = false;

  serviceUp = await isPortBusy();
  counts = readCounts();

  if (!INTERACTIVE) return;

  // 不做模式切换，直接在 raw 模式里等一次 Enter，避免 readline 抢走 stdin 后卡死
  if (item.run === startServer) return;
  awaitingReturn = true;
  process.stdout.write(`\n  ${dim('按 Enter 返回菜单')} `);
}

async function menu() {
  serviceUp = await isPortBusy();
  counts = readCounts();
  registered = await detectRegistered();

  if (!INTERACTIVE) {
    // 管道/重定向时退化成编号列表
    items.forEach((item, i) => console.log(`  ${i + 1}. ${item.label}`));
    const answer = await ask('输入编号后回车');
    const index = Number(answer.trim()) - 1;
    if (index >= 0 && index < items.length) await runItem(index);
    else info('没有选择，退出');
    return;
  }

  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdout.write('\u001b[?25l');
  frame();

  const exit = () => {
    process.stdout.write('\u001b[?25h');
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.exit(0);
  };

  process.stdin.on('keypress', async (_str, key) => {
    if (busy || !key) return;
    if (key.ctrl && key.name === 'c') return exit();

    if (awaitingReturn) {
      if (key.name === 'q' || key.name === 'escape') return exit();
      if (key.name === 'return' || key.name === 'enter' || key.name === 'space') {
        awaitingReturn = false;
        clearScreen();
        return frame();
      }
      return;
    }

    if (key.name === 'q' || key.name === 'escape') return exit();
    if (key.name === 'up' || key.name === 'k') {
      cursor = (cursor - 1 + items.length) % items.length;
      return frame();
    }
    if (key.name === 'down' || key.name === 'j') {
      cursor = (cursor + 1) % items.length;
      return frame();
    }
    if (key.name === 'return' || key.name === 'enter') return runItem(cursor);
    if (/^[1-9]$/.test(key.sequence || '')) {
      const index = Number(key.sequence) - 1;
      if (index < items.length) {
        cursor = index;
        frame();
        return runItem(index);
      }
    }
  });
}

/* ── 命令行入口 ───────────────────────────────────────────────── */

if (has('--start')) {
  await startServer();
} else if (has('--register')) {
  await registerShortcut();
} else if (has('--rebuild')) {
  await rebuild();
} else if (has('--status')) {
  const up = await isPortBusy();
  const { sets, total } = readCounts();
  info(`服务 ${up ? '运行中' : '未启动'} ${up ? dim(URL_APP) : ''}`);
  info(`动画 ${sets} 组 / ${total} 个`);
  registered = await detectRegistered();
  if (!registered) info('快捷 lp 未注册（菜单里可以注册）');
  else if (inCurrentPath()) info('快捷 lp 已注册，直接输入 lp 可用');
  else warn('快捷 lp 已注册，但当前终端 PATH 是旧的：新开一个终端，或先直接运行 lp.cmd');
} else if (has('--doctor')) {
  const files = ['lp', 'lp.cmd', 'lp.ps1'].map((f) => [f, existsSync(join(BIN_DIR, f))]);
  info(`目录 ${dim(BIN_DIR)}`);
  for (const [name, okFile] of files) {
    if (okFile) ok(`启动器 ${name} 存在`);
    else warn(`启动器 ${name} 缺失（运行 --register 重新生成）`);
  }
  registered = await detectRegistered();
  if (registered) ok('用户 PATH 已包含该目录');
  else warn('用户 PATH 未包含该目录，运行 --register');

  if (inCurrentPath()) ok('当前终端可以直接输入 lp');
  else {
    warn('当前终端的 PATH 是旧的（PATH 只在进程启动时读取一次）');
    info(`立刻可用：${dim(`"${LP_CMD}"`)}`);
    info('或者新开一个终端再输入 lp');
  }
} else if (has('--help') || has('-h')) {
  console.log(`
  Lottie Preview CLI

    node main/cli.mjs              打开菜单
    node main/cli.mjs --start      启动服务
    node main/cli.mjs --register   注册 lp 快捷指令
    node main/cli.mjs --rebuild    重建索引
    node main/cli.mjs --status     查看状态
    node main/cli.mjs --doctor     诊断 lp 快捷指令
`);
} else {
  await menu();
}
