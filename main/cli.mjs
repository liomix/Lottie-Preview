#!/usr/bin/env node
/**
 * cli.mjs —— 启动菜单
 *
 *   node main/cli.mjs               打开菜单
 *   node main/cli.mjs --start       直接启动服务
 *   node main/cli.mjs --register    注册 lte 快捷指令
 *   node main/cli.mjs --rebuild     重建索引
 *   node main/cli.mjs --status      查看状态
 */
import { spawn, execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'node:net';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { buildIndex } from './tools/build-manifest.mjs';
import { loadConfig } from './lib/config.mjs';
import { accent, green, dim, info, ok, warn, fail, visibleLength } from './lib/logger.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const config = loadConfig(root);
const DEMO_DIR = config.demoDir;
const COLLECT_DIR = config.collectDir;
const PORT = 4173;
const URL_APP = `http://localhost:${PORT}/main/`;
const BIN_DIR = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'LottiePreview', 'bin');
const LTE_CMD = join(BIN_DIR, 'lte.cmd');

const execFileAsync = promisify(execFile);
const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);

/* ── 状态 ─────────────────────────────────────────────────────── */

function readCounts() {
  try {
    const index = JSON.parse(readFileSync(join(DEMO_DIR, 'manifest.json'), 'utf8'));
    const sets = (index.sets || []).filter((set) => !set.parent).length;
    return { sets, total: index.total ?? 0 };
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

const compatDir = () => join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps');
const inCurrentPath = () => (process.env.PATH || '').toLowerCase().includes(BIN_DIR.toLowerCase());
const compatInPath = () => (process.env.PATH || '').toLowerCase().includes(compatDir().toLowerCase());

/** lte 是否已注册：文件在，且用户 PATH（持久值）包含所在目录 */
async function detectRegistered() {
  if (!existsSync(LTE_CMD)) return false;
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

/** 正在监听端口的进程号（Windows 用 netstat，其它平台用 lsof） */
async function listenerPid() {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'tcp'], { timeout: 8000 });
      const line = stdout.split('\n').find((l) => new RegExp(`:${PORT}\\s.*LISTENING`, 'i').test(l));
      return line ? line.trim().split(/\s+/).pop() : '';
    }
    const { stdout } = await execFileAsync('lsof', ['-nP', `-i:${PORT}`, '-sTCP:LISTEN', '-t'], { timeout: 5000 });
    return stdout.trim().split('\n')[0] || '';
  } catch {
    return '';
  }
}

async function stopServer() {
  const pid = await listenerPid();
  if (!pid) {
    info('服务没在跑，不用停');
    return;
  }

  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/PID', pid, '/T', '/F'], { timeout: 10000 }).catch(() => {});
  } else {
    try {
      process.kill(Number(pid), 'SIGTERM');
    } catch { /* 已经没了 */ }
  }

  // 等端口真的释放，别让下一次 lte 撞上"已在运行"
  for (let i = 0; i < 20; i++) {
    if (!(await isPortBusy())) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  if (await isPortBusy()) warn(`进程 ${pid} 还占着 ${PORT}，需要手动结束`);
  else ok(`服务已停止${dim(`（PID ${pid}）`)}`);
}

async function startServer({ window: asWindow = false } = {}) {
  if (await isPortBusy()) {
    const pid = await listenerPid();
    warn(`服务已在运行 ${dim(URL_APP)}${pid ? dim(`（PID ${pid}）`) : ''}`);
    openBrowser();
    info(`已打开页面。要停就关掉 ${accent('Lottie Preview')} 那个窗口（右上角 ×）`);
    return;
  }

  const server = join(here, 'server.mjs');
  info('正在启动 Lottie 预览服务…');

  // 独立窗口：能看日志，关掉窗口就等于停掉服务 —— 从任意终端 / 快捷方式唤起都一样
  if (asWindow && process.platform === 'win32') {
    spawn('cmd', ['/c', `start "Lottie Preview" "${process.execPath}" "${server}" --open`], {
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    }).unref();

    for (let i = 0; i < 48; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (await isPortBusy()) break;
    }
    if (!(await isPortBusy())) {
      warn('服务窗口没起来，直接在前台跑一次看报错：node main/server.mjs --open');
      return;
    }
    ok('服务在独立窗口里运行，关掉它（右上角 ×）就停了');
    return;
  }

  const child = spawn(process.execPath, [server, '--open'], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
}

/**
 * 往 PowerShell 配置文件里写一个 lte 函数（带标记块，可重复执行）。
 *
 * 为什么叫 lte 不叫 lp：PowerShell 自带别名 `lp → Out-Printer`（AllScope），别名优先级
 * 高于函数、也高于 PATH 上的同名程序，敲 lp 只会静默打印；而 AllScope 别名又改不动
 * （Set-Alias 会报「无法从别名删除 AllScope 选项」）。换个没被占用的名字最省事。
 *
 * 函数仍然值得写：常驻宿主（Windows Terminal / VS Code）里 PATH 还是旧值，
 * 函数用绝对路径，新开标签页立刻就能用。
 */
function installProfile() {
  const docs = join(process.env.USERPROFILE || homedir(), 'Documents');
  const targets = [join(docs, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1')];
  const ps7Dir = join(docs, 'PowerShell');
  if (existsSync(ps7Dir)) targets.push(join(ps7Dir, 'Microsoft.PowerShell_profile.ps1'));

  const lteCmd = LTE_CMD.replace(/'/g, "''");
  const block = [
    '# >>> Lottie Preview >>>',
    `$lteCmd = '${lteCmd}'`,
    'if (Test-Path $lteCmd) {',
    '  function global:lte { & $lteCmd @args }',
    '}',
    '# <<< Lottie Preview <<<',
  ].join('\n');

  const written = [];
  for (const file of targets) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const cleaned = old.replace(/# >>> Lottie Preview >>>[\s\S]*?# <<< Lottie Preview <<<\n?/g, '');
      const gap = cleaned && !cleaned.endsWith('\n') ? '\n' : '';
      writeFileSync(file, `${cleaned}${gap}${block}\n`, 'utf8');
      written.push(file);
    } catch (err) {
      warn(`写入 PowerShell 配置失败 ${file}：${String(err.message).split('\n')[0]}`);
    }
  }
  return written;
}

async function registerShortcut() {
  mkdirSync(BIN_DIR, { recursive: true });

  const cli = join(here, 'cli.mjs');
  const cliPosix = cli.replace(/\\/g, '/');

  // 三种终端都能命中：cmd/PowerShell 走 .cmd，PowerShell 可直接跑 .ps1，Git Bash 走无扩展名脚本。
  // 不带参数 = 起服务（独立窗口 + 打开页面），带参数就原样交给 cli：lte stop / lte status / lte rebuild ...
  writeFileSync(
    LTE_CMD,
    [
      '@echo off',
      'setlocal',
      'where node >nul 2>nul',
      'if errorlevel 1 (',
      '  echo [ERROR] Node.js not found in PATH. Install Node 20+ first.',
      '  pause',
      '  exit /b 1',
      ')',
      'if "%~1"=="" (',
      `  node "${cli}" --start --window`,
      ') else (',
      `  node "${cli}" %*`,
      ')',
      'set "code=%errorlevel%"',
      'if not "%code%"=="0" (',
      '  echo [ERROR] exit code %code%',
      '  pause',
      ')',
      '',
    ].join('\r\n'),
    'utf8'
  );

  writeFileSync(
    join(BIN_DIR, 'lte.ps1'),
    [
      "if (-not (Get-Command node -ErrorAction SilentlyContinue)) {",
      "  Write-Host '[ERROR] Node.js not found in PATH. Install Node 20+ first.'",
      '  exit 1',
      '}',
      'if ($args.Count -eq 0) {',
      `  node "${cli}" --start --window`,
      '} else {',
      `  node "${cli}" @args`,
      '}',
      '',
    ].join('\n'),
    'utf8'
  );

  const sh = join(BIN_DIR, 'lte');
  writeFileSync(
    sh,
    [
      '#!/bin/sh',
      'if ! command -v node >/dev/null 2>&1; then',
      '  echo "[ERROR] Node.js not found in PATH"',
      '  exit 1',
      'fi',
      'if [ "$#" -eq 0 ]; then',
      `  exec node "${cliPosix}" --start --window`,
      'else',
      `  exec node "${cliPosix}" "$@"`,
      'fi',
      '',
    ].join('\n'),
    'utf8'
  );
  try {
    chmodSync(sh, 0o755);
  } catch { /* Windows 上 chmod 可能无效，忽略 */ }
  info(`已写入 ${dim(BIN_DIR)}`);

  const profiles = installProfile();
  for (const file of profiles) info(`已写入 PowerShell 配置 ${dim(file)}`);

  // WindowsApps 本来就在几乎所有终端的 PATH 里，放一份进去，旧窗口也能立刻用
  const compatDir = join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps');
  if (existsSync(compatDir)) {
    try {
      copyFileSync(LTE_CMD, join(compatDir, 'lte.cmd'));
      copyFileSync(sh, join(compatDir, 'lte'));
      chmodSync(join(compatDir, 'lte'), 0o755);
      info(`已在 ${dim(compatDir)} 放一份（该目录本来就在 PATH 里，旧终端也认）`);
    } catch {
      warn('系统兜底目录不可写，已跳过（不影响 PATH 方式）');
    }
  }

  // 清掉旧名字留下的启动器，免得 `where lp` 还指着一堆死文件
  for (const stale of [join(BIN_DIR, 'lp'), join(BIN_DIR, 'lp.cmd'), join(BIN_DIR, 'lp.ps1'), join(compatDir, 'lp'), join(compatDir, 'lp.cmd')]) {
    try {
      if (existsSync(stale)) unlinkSync(stale);
    } catch { /* 被占用就算了 */ }
  }

  registered = await detectRegistered();
  if (registered) {
    ok('lte 已经在用户 PATH 里');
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
      ok(stdout.includes('added') ? '已加入用户 PATH' : 'lte 已存在于用户 PATH');
    } catch (err) {
      warn(`自动写入 PATH 失败：${String(err.message).split('\n')[0]}`);
      info(`请手动把 ${dim(BIN_DIR)} 加入 PATH`);
    }
  }

  // 通知资源管理器环境变量变了，新开的窗口才能拿到（失败不影响使用）
  broadcastEnv();
  process.env.PATH = `${process.env.PATH};${BIN_DIR}`;

  if (inCurrentPath() || compatInPath()) {
    info(`现在就能用：直接输入 ${accent('lte')}`);
  } else {
    info(`当前终端连兜底目录都不在 PATH 里，先跑一次：${dim(`"${LTE_CMD}"`)}`);
    info('或者关掉这个窗口，重新开一个终端再输入 lte');
  }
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
  if (config.error) warn(config.error);
  if (config.notice) warn(config.notice);
  const result = await buildIndex({ log: false, demoDir: DEMO_DIR });
  ok(`索引重建完成：${result.sets.filter((set) => !set.parent).length} 组 / ${result.total} 个`);
}

/** 目录可能还没建（收藏夹第一次用），先建再打开 */
function openFolder(full, { create = false } = {}) {
  if (create && !existsSync(full)) {
    try {
      mkdirSync(full, { recursive: true });
    } catch (err) {
      warn(`目录创建失败：${err.message}`);
      return;
    }
  }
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
  { label: '启动预览服务', hint: '独立窗口跑服务，关窗口即停止', run: () => startServer({ window: true }) },
  { label: '注册 lte 快捷指令', hint: '之后任意终端输入 lte 即可', run: registerShortcut },
  { label: '重建动画索引', hint: '扫描素材目录下的文件夹', run: rebuild },
  { label: '打开素材文件夹', run: () => openFolder(DEMO_DIR) },
  { label: '打开收藏夹', run: () => openFolder(COLLECT_DIR, { create: true }) },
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
    !registered ? dim('lte 未注册')
    : (inCurrentPath() || compatInPath()) ? green('lte 已注册')
    : `${green('lte 已注册')} ${dim('（当前终端需要重开）')}`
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

// 参数既认 --flag，也认裸词：lte stop / lte start / lte status
const word = argv.find((a) => !a.startsWith('-'));

if (has('--stop') || word === 'stop') {
  await stopServer();
} else if (has('--restart') || word === 'restart') {
  await stopServer();
  await startServer({ window: has('--window') });
} else if (has('--start') || word === 'start') {
  await startServer({ window: has('--window') });
} else if (has('--register')) {
  await registerShortcut();
} else if (has('--rebuild') || word === 'rebuild') {
  await rebuild();
} else if (has('--status') || word === 'status') {
  const up = await isPortBusy();
  const { sets, total } = readCounts();
  if (config.error) warn(config.error);
  if (config.notice) warn(config.notice);
  info(`服务 ${up ? '运行中' : '未启动'} ${up ? dim(URL_APP) : ''}`);
  if (up) info(`停止：关掉 ${accent('Lottie Preview')} 窗口（右上角 ×）`);
  info(`素材 ${dim(DEMO_DIR)}${config.custom.demo ? dim('  ← lottie.config.json') : dim('  (默认)')}`);
  info(`收藏 ${dim(COLLECT_DIR)}${config.custom.collect ? dim('  ← lottie.config.json') : dim('  (默认)')}`);
  info(`动画 ${sets} 组 / ${total} 个`);
  registered = await detectRegistered();
  if (!registered) info('快捷 lte 未注册（菜单里可以注册）');
  else if (inCurrentPath() || compatInPath()) info('快捷 lte 已注册，直接输入 lte 可用');
  else warn('快捷 lte 已注册，但当前终端 PATH 里没有它：新开终端，或直接运行 lte.cmd');
} else if (has('--doctor')) {
  const files = ['lte', 'lte.cmd', 'lte.ps1'].map((f) => [f, existsSync(join(BIN_DIR, f))]);
  info(`目录 ${dim(BIN_DIR)}`);
  const compat = join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps');
  const compatOk = existsSync(join(compat, 'lte.cmd'));
  info(`兜底目录 ${dim(compat)} ${compatOk ? dim('已放一份') : dim('未放')}`);
  for (const [name, okFile] of files) {
    if (okFile) ok(`启动器 ${name} 存在`);
    else warn(`启动器 ${name} 缺失（运行 --register 重新生成）`);
  }
  registered = await detectRegistered();
  if (registered) ok('用户 PATH 已包含该目录');
  else warn('用户 PATH 未包含该目录，运行 --register');

  if (inCurrentPath()) ok('当前终端可以直接输入 lte');
  else if (compatInPath()) {
    ok('当前终端的 PATH 是旧值，但兜底目录在里面，lte 依然可用');
    info('新开的终端会自动使用正式目录，效果一样');
  } else {
    warn('当前终端既没有新目录，也没有兜底目录');
    info(`立刻可用：${dim(`"${LTE_CMD}"`)}`);
    info('或者新开一个终端再输入 lte');
  }
} else if (has('--help') || has('-h')) {
  console.log(`
  Lottie Preview CLI

    node main/cli.mjs              打开菜单
    node main/cli.mjs --start      启动服务（前台）
    node main/cli.mjs --start --window   在独立窗口里启动服务
    node main/cli.mjs --stop       停止服务
    node main/cli.mjs --restart    重启服务
    node main/cli.mjs --register   注册 lte 快捷指令
    node main/cli.mjs --rebuild    重建索引
    node main/cli.mjs --status     查看状态
    node main/cli.mjs --doctor     诊断 lte 快捷指令

  装了快捷指令之后：
    lte            起服务（独立窗口）+ 打开页面
    lte stop       停止服务
    lte status     看状态
`);
} else {
  await menu();
}
