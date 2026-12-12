<p align="center">
  <img src="main/assets/app-icon.png" width="112" alt="Lottie Preview">
</p>

<h1 align="center">Lottie Preview</h1>

<p align="center">
  把 <code>demo</code> 里的 Lottie 动画与图片整屏铺开，滚动即播，点开细看
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.0-blue?style=flat-square" alt="version">
  <img src="https://img.shields.io/badge/node-%E2%89%A520-3c873a?style=flat-square" alt="node">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen?style=flat-square" alt="dependencies">
</p>

<p align="center">
  <a href="#-快速开始">快速开始</a> ·
  <a href="#-怎么用">怎么用</a> ·
  <a href="#-特性">特性</a> ·
  <a href="#-目录结构">目录结构</a> ·
  <a href="#-本地接口">本地接口</a> ·
  <a href="#-常见问题">常见问题</a>
</p>

<p align="center">
  <img src="docs/screenshot.png" width="880" alt="截图">
</p>

## 🚀 快速开始

需要 Node.js 20 或更高版本，不需要安装任何依赖。

双击根目录的 `start.bat` 会打开启动菜单：

```
  Lottie Preview  本地动画预览台
  ────────────────────────────────────────────────────
  服务  未启动
  动画  2 组 · 343 个
  快捷  lp 未注册
  ────────────────────────────────────────────────────
  ❯ 1  启动预览服务      启动服务并打开浏览器
    2  注册 lp 快捷指令  之后任意终端输入 lp 即可
    3  重建动画索引      扫描 demo/ 下的文件夹
    4  打开 demo 文件夹
    5  打开收藏夹
    6  退出
  ────────────────────────────────────────────────────
  ↑↓ 选择 · Enter 执行 · 数字直选 · q 退出
```

也可以直接敲命令：

```bash
node main/cli.mjs                # 菜单
node main/cli.mjs --start        # 启动服务并打开浏览器
node main/cli.mjs --register     # 注册 lp 快捷指令
node main/cli.mjs --rebuild      # 重建索引
node main/cli.mjs --status       # 查看状态
node main/cli.mjs --doctor       # 诊断 lp 快捷指令

node main/server.mjs --open      # 只要服务，不要菜单
node main/server.mjs 8080        # 换端口
```

启动后浏览器会自动打开。所有动画、索引和代码都在仓库里，断网也能用。

### 用 lp 一键启动

菜单里选「注册 lp 快捷指令」后，会在 `%LOCALAPPDATA%\LottiePreview\bin` 写三个启动器，并把该目录加入**用户 PATH**（无需管理员权限）：

| 文件 | 适用于 |
| --- | --- |
| `lp.cmd` | cmd、PowerShell |
| `lp.ps1` | PowerShell 显式调用 |
| `lp` | Git Bash 等 POSIX shell |

之后直接输入 `lp` 即可启动服务并打开页面；服务已在运行时不会重复启动，只打开页面。

这里还有一个兜底：同样的启动器会再放一份到 `%LOCALAPPDATA%\Microsoft\WindowsApps`。这个目录本来就在几乎所有终端的 PATH 里，所以**即使当前窗口是注册之前开的，`lp` 也能立刻用**。

PATH 只在进程创建时复制一次。Windows Terminal、VS Code、cmder 这类常驻宿主，新开一个标签页仍然是宿主的旧环境块，只有宿主进程本身重启后才会拿到新值——这就是「明明是新开终端却找不到 lp」的常见原因。判断方法：

```bash
where lp        # cmd
Get-Command lp  # PowerShell
command -v lp   # Git Bash
```

有输出说明 PATH 已经对了；没有就说明这个窗口的环境是旧的，直接跑一次诊断：

```bash
node main/cli.mjs --doctor
```

它会逐项说明启动器是否齐全、用户 PATH 是否包含、当前终端是否可用兜底目录，并给出立即可用的完整路径。

项目换位置后重新注册一次即可。

> ⚠️ 不要用 `file://` 双击 `main/index.html`。浏览器会拦截 ES 模块，页面不会运行，收藏和复制也无法写文件。必须通过上面的命令用本地服务器打开。

## 🧭 怎么用

**浏览**　顶部的「收藏」是固定分集，其余每一项对应 `demo/` 下的一个文件夹。文件夹可以再套文件夹：选中带子集的父级时，下面会多出一行子集，而父级那一格本身就是整棵子树的合集，点某个子集就只留那一组。默认打开上次看的分集，第一次进来时选资源最多的那一组。滚到哪播到哪，滚走的格子会立刻释放，不会在后台空转。

**搜索**　顶栏搜索框固定在中间，输入即出现建议：最多 8 条，命中片段高亮，右侧标注所属分集与尺寸。`↑` `↓` 选择，`Enter` 打开，`Esc` 收起。

**预览**　点任意格子打开 880×620 的弹窗：可播放暂停、逐帧、拖进度、0.25×–4× 变速、切循环、换画布背景（棋盘格 / 深 / 白 / 蓝 / 取色），也能在「适应」与「铺满」之间切换。`Esc` 或点遮罩退出。图片没有时间轴，进度条会整个收起来，播放 / 循环 / 倍速置灰，只留上一张 / 下一张、背景与缩放。

**右键**　收藏、复制、删除，以及批量删除：

- **收藏 / 取消收藏**：把该动画复制进 `main/collect/` 或从那里删除。已收藏的动画（包括 `demo` 里的原件）会直接显示「取消收藏」。
- **复制**：把文件本身（`.json` 或图片）放进 Windows 剪贴板，在资源管理器或编辑器里直接 `Ctrl+V` 粘贴。不支持的环境自动退回「另存为 / 下载」。鼠标停在格子上直接按 `Ctrl+C` 是同一件事，只是失败时不弹保存框。
- **删除 / 批量删除**：单个删除确认一次就没了。「批量删除」进选择模式——右键的那一格先选上，之后点谁选谁，格子浮出勾选圈、没选的压暗；底部出现 `已选 N 个 · 全选 · 删除 · 取消` 一条，`Delete` 直接进确认，`Esc` 退出。删除走一次请求，服务端逐条删、逐条校验路径，删完立刻重建索引。

**加资源**　把文件夹、`.json` 或 `svg` / `png` / `jpg` / `gif` / `webp` 图片丢进 `demo/` 即被收录，页面会自动出现新的分集并提示；文件夹还能再套文件夹，层级会自己变成顶部的第二行。删掉文件同样会实时更新。图片尺寸从文件头直接读（PNG 的 IHDR、JPEG 的 SOF、GIF 的屏幕描述符、WebP 的 VP8/VP8L/VP8X、SVG 的 viewBox），不靠浏览器试错，所以索引一生成就有准确的宽高比。会自己动的 gif 和 SMIL svg 照常动，只是没有可拖的时间轴。

**主题**　顶栏按钮切换深色与浅色，选择会被记住。切换时会先停一下网格播放再换肤，避免几十个动画同时重绘而卡顿。浅色模式下画布也会铺白，方便检验图标在白底上的表现。

**快捷键**

| 按键 | 位置 | 动作 |
| --- | --- | --- |
| `空格` | 弹窗 | 播放 / 暂停 |
| `←` `→` | 弹窗 | 上一帧 / 下一帧，按住 `Shift` 走 10 帧 |
| `Home` `End` | 弹窗 | 首帧 / 末帧 |
| `K` `J` | 弹窗 | 上一个 / 下一个动画 |
| `Esc` | 弹窗 | 关闭弹窗 |
| `Ctrl` `C` | 网格 | 复制鼠标下那个文件（等同右键「复制」） |
| `Delete` | 网格 | 删除选中项（批量选择模式） |
| `Esc` | 网格 | 退出批量选择 |
| `?` | 网格 | 快捷键面板 |

## ✨ 特性

- 🖼 **整屏网格**：列宽自适应，1440 宽度下 7 列；长名字优先在 `_` 处折行
- ⚡ **懒加载播放**：进视口才创建实例，加载完就播，滚出立即销毁；同屏上限 64 个
- 📷 **动画与图片同权**：`svg` / `png` / `jpg` / `gif` / `webp` 和 Lottie 走同一套网格、搜索、收藏、预览台，格子里是 `<img>` 还是播放器由索引里的一个字段决定
- 🎞 **单循环驱动**：所有格子共用一个 `requestAnimationFrame`，按 30fps 手动步进，几十个同屏也不掉帧
- 🪟 **弹窗预览**：不打断浏览，播放控制、倍速、背景、缩放齐全
- 🔍 **搜索建议**：前缀优先排序，键盘可全程操作
- ⭐ **收藏夹**：一键复制到 `main/collect/`，随收藏自动出现在分集里
- 📋 **文件级复制**：写进系统剪贴板，粘出来就是完整 `.json`
- 🌗 **明暗双主题**：先停帧再换肤，首屏前应用，不闪白
- 🧩 **零依赖零构建**：没有打包器、没有 CDN，改完刷新即生效
- 🗂 **多级分集**：`demo/A/B` 自然成为 A 的子集，父级视图合并整棵子树
- 🧭 **可回退的路由**：`pushState` 打开弹窗，浏览器后退直接回网格
- 📡 **自动收录**：监听 `demo/` 目录，拖进来的动画集自动登记并实时推送到页面
- ⌨️ **启动菜单**：方向键选择启动服务、注册 `lp`、重建索引；日志统一 `[INFO]` 格式并带颜色

## 📁 目录结构

```
.
├── main/                      应用本体
│   ├── index.html             顶栏 / 分集 / 网格 / 弹窗 / 菜单
│   ├── css/app.css            全部样式
│   ├── assets/                站点图标（256px 与 64px）
│   ├── js/                    入口、播放器（Lottie / 图片 / 门面）、加载器、控件
│   ├── lib/logger.mjs         统一日志与颜色
│   ├── lib/image-size.mjs     零依赖读 PNG / JPEG / SVG 尺寸
│   ├── collect/               收藏夹
│   ├── cli.mjs                启动菜单与命令行入口
│   ├── tools/build-manifest.mjs  重建索引
│   ├── server.mjs             零依赖服务器与本地接口
│   └── package.json
├── demo/                      资源集，每个子文件夹是一个分集（可以再嵌套，放动画或图片都行）
│   ├── manifest.json          唯一的一份索引：分集树 + 全部动画的元信息
│   ├── Custom/                单个分集
│   └── Telegram-Sticker/      也可以只当分组用
│       ├── Duck/                  子集
│       └── Animated Emoji/        子集
├── docs/screenshot.png        本文截图
├── start.bat                  Windows 一键启动
└── README.md
```

往 `demo/` 里拖一个新文件夹就行：服务器在监听这个目录，放进去的 `.json` 会自动登记，几秒后页面上就多出一个分集，不用重启、不用刷新。

索引脚本只在没有服务器的场合才需要手动跑（比如把项目部署到静态托管）：

```bash
node main/tools/build-manifest.mjs
```

## 🔌 本地接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/collect` | `{ path }`，复制到 `main/collect/` |
| `POST` | `/api/uncollect` | `{ path }`，从 `main/collect/` 删除 |
| `GET` | `/api/collect` | 收藏列表与元信息 |
| `POST` | `/api/delete` | `{ path }`，删除 `demo/` 或收藏夹中的文件 |
| `POST` | `/api/copy` | `{ path }`，写入 Windows 剪贴板 |
| `GET` | `/api/events` | SSE，索引变化时把新的分集列表推给页面 |
| `POST` | `/api/scan` | 立即重建一次索引 |

接口只接受项目内以 `.json` 结尾的路径，并用 `normalize` 防目录穿越。纯静态托管没有这些接口时，收藏会提示需要本地服务器，复制会自动降级。

## ❓ 常见问题

**为什么必须启动服务器？** 页面用了 ES 模块，浏览器不允许 `file://` 加载；收藏与复制需要服务端写文件、写剪贴板。

**浅色模式下有些图标看不见？** Telegram 这批动画大量是白色矢量，白底上自然接近隐形，这正是用来检查白底表现的方式，切回深色即可。

**收藏的文件去哪了？** 在 `main/collect/`，文件名保持不变，可以直接拿去用。

**支持哪些格式？** Lottie 认 `.json`，图片认 `.svg` / `.png` / `.jpg` / `.jpeg` / `.gif` / `.webp`；同一套网格里可以混着放。想再加格式，在 `main/lib/image-size.mjs` 里补一个尺寸解析、把后缀加进 `IMAGE_EXT` 与 `server.mjs` 的 `MEDIA_EXT` 即可。

**支持别的资源集吗？** 在 `demo/` 下新建文件夹放 `.json` 或图片即可，文件夹还能再套文件夹（`demo/A/B`，层数不限）；服务器会监听并自动收录，界面随之多一个分集或多一行子集。

**日志的格式和颜色？** 命令行输出统一是 `[INFO] 内容`，INFO 青、OK 绿、WARN 黄、ERROR 红。想关掉颜色，设置环境变量 `NO_COLOR=1`，或在命令后加 `--no-color`。

**为什么 clone 下来 `demo/` 是空的？** 动画资源不进版本库。`.gitignore` 里写的是 `demo/*` 加 `!demo/.gitkeep`——只忽略目录内容、保留占位文件，这样目录本身能被 Git 记住。收藏夹同理。注意不能写成 `demo/`，父目录被整体忽略后 `!` 无法再把 `.gitkeep` 捞回来。

<p align="center">
  <sub>Built with vanilla HTML, CSS and JavaScript.</sub>
</p>
