/**
 * main.js
 * 入口：资源网格（收藏 + demo/ 各文件夹）+ 预览弹窗。
 * 动画和图片同权：格子里既能是 Lottie，也能是 SVG / PNG / JPG。
 *
 * 网格里的每一格用 `<集>/<名字>` 作为唯一 key —— 收藏里的文件名和 demo 里的可能重名，
 * 用 key 才不会互相顶掉。
 */

import { MediaPlayer } from './media-player.js';
import { FileLoader } from './file-loader.js';
import { Controls } from './controls.js';

const $ = (id) => document.getElementById(id);
/** 拼 HTML 时的转义：文件名里偶尔有 & ' " 之类 */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
/** 索引里的 x 是后缀，老索引没有就按 json 认 */
const fileOf = (item) => `${item.n}.${item.x || 'json'}`;
/** 拼磁盘上的绝对路径：root 是 Windows 风格就用反斜杠 */
const absolute = (root, rel) => {
  if (!root) return rel;
  const sep = root.includes('\\') ? '\\' : '/';
  return root.replace(/[\\/]+$/, '') + sep + rel.split('/').filter(Boolean).join(sep);
};
/** 一格的身份：集 + 完整文件名（同名不同后缀也能区分） */
const keyOf = (item) => `${item.s}/${fileOf(item)}`;
const DEMO_ROOT = '/demo'; // 服务端虚拟挂载点，真实目录由 lottie.config.json 决定
const SETS_URL = `${DEMO_ROOT}/manifest.json`;
const COLLECT_BASE = '/collect';
const COLLECT_API = '/api/collect';
const COPY_API = '/api/copy';
const MAX_CELLS = 96; // 同屏实例上限：屏幕内的永远挤得进来（挤掉屏幕外的），大方一点省得来回建
const CELL_FPS = 30;

/* ═══════════════ 提示条 ═══════════════ */
const toastEl = $('toast');
const toastText = $('toast-text');
const toastIcon = toastEl.querySelector('.toast__icon use');
let toastTimer = 0;

function toast(message, kind = 'info') {
  toastText.textContent = message;
  toastEl.dataset.kind = kind;
  toastIcon.setAttribute('href', kind === 'error' ? '#i-alert' : '#i-info');
  toastEl.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2600);
}

/* ═══════════════ 主题 ═══════════════ */
const themeBtn = $('theme-btn');

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('lp-theme', theme); } catch { /* 隐私模式忽略 */ }
  const toLight = theme !== 'light';
  const label = toLight ? '切换到白天' : '切换到黑夜';
  themeBtn.title = label;
  themeBtn.setAttribute('aria-label', label);
}

setTheme(document.documentElement.dataset.theme);

/* ═══════════════ 收藏（服务端复制文件） ═══════════════ */
async function fetchCollect() {
  try {
    const res = await fetch(COLLECT_API, { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    const root = data.root || '';
    return (data.items || []).map((item) => ({
      ...item,
      s: 'collect',
      base: COLLECT_BASE,
      p: `collect/${fileOf(item)}`,
      ap: absolute(root, fileOf(item)),
    }));
  } catch {
    return [];
  }
}

/* ═══════════════ 动画集网格 ═══════════════ */
class Gallery {
  #root = $('gallery');
  #chips = $('chips');
  #empty = $('gallery-empty');
  #sheet = $('sheet');
  #onPick;

  #sets = []; // 扁平分集：{ id, label, parent, count, total }
  #items = [];
  #collected = new Set();
  #byKey = new Map();
  #byName = new Map();
  #cells = new Map();
  #playing = new Map();
  #observer;
  #onscreen; // 第二个视口观察器：只认真正落在可见区域里的格子
  #visible = new Set(); // 正在被看见的格子 key —— 只有它们逐帧渲染
  #resizer; // 画布尺寸跟着格子走
  #raf = 0;
  #lastTick = 0;
  #pausedAt = 0;
  #running = true;
  #active = '';
  #filter = { path: 'collect', query: '' };
  #selecting = false;
  #picked = new Set();
  #onSelect = () => {};
  #seq = 0; // 请求序号：并发刷新时只认最后一次，旧的直接丢掉
  #stamp = ''; // 当前这份索引的 generatedAt，用来跳过重复推送
  #inflight = null; // 正在跑的那次刷新

  constructor({ onPick, onSelect }) {
    this.#onPick = onPick;
    if (onSelect) this.#onSelect = onSelect;
    this.#observer = new IntersectionObserver((entries) => this.#onIntersect(entries), {
      root: this.#sheet,
      rootMargin: '320px 0px',
    });
    // 预加载范围比视口宽一圈，但只有真正可见的才逐帧渲染：
    // 屏幕外那些先停住，滚回来时按时间轴直接跳到该在的那一帧
    this.#onscreen = new IntersectionObserver((entries) => {
      entries.forEach((item) => {
        const cell = item.target.closest('.cell');
        if (!cell) return;
        const key = cell.dataset.key;
        if (!item.isIntersecting) {
          this.#visible.delete(key);
          return;
        }
        this.#visible.add(key);
        const entry = this.#playing.get(key);
        if (entry) this.#paint(key, entry); // 立刻补一帧：滚进来的格子不该先空一下
        this.#run(); // 全在屏幕外时循环会停，这里把它叫醒
      });
    }, { root: this.#sheet });
    this.#root.addEventListener('click', (e) => {
      const cell = e.target.closest('.cell');
      if (!cell) return;
      if (this.#selecting) this.#togglePick(cell.dataset.key);
      else this.#onPick(cell.dataset.key);
    });
    this.#chips.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip || chip.dataset.path === this.#filter.path) return;
      this.goPath(chip.dataset.path);
    });
    // canvas 的像素尺寸是建实例时定的，容器尺寸一变就得重铺，否则会被 CSS 拉糊
    //（顺带兜住「创建时容器还是 0×0」这种情况：尺寸一到位就自动补上）
    this.#resizer = new ResizeObserver((entries) => {
      for (const item of entries) {
        const cell = item.target.closest('.cell');
        const entry = cell && this.#playing.get(cell.dataset.key);
        // 动画还没加载完时 lottie 内部还没有画布，这时候 resize() 会抛错，
        // 一抛错同一批回调里剩下的格子就全被跳过了 —— 所以先等 ready
        if (!entry?.ready || !entry.anim || entry.anim.isDestroyed) continue;
        const { width, height } = item.contentRect;
        if (entry.w === width && entry.h === height) continue; // 尺寸没变就别重铺
        entry.w = width;
        entry.h = height;
        try {
          entry.anim.resize();
        } catch { /* 个别动画重铺失败不影响其它格子 */ }
      }
    });
  }

  get items() { return this.#items; }

  /** 当前路径下的动画：父分集把整棵子树的都算进来 */
  get filtered() {
    const q = this.#filter.query.trim().toLowerCase();
    if (q) return this.#items.filter((item) => item.n.toLowerCase().includes(q));
    const path = this.#filter.path;
    if (path === 'collect') return this.#items.filter((item) => item.s === 'collect');
    return this.#items.filter((item) => item.s === path || item.s.startsWith(`${path}/`));
  }

  /** 搜索建议：全局匹配，前缀优先 */
  suggest(query, limit = 8) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hit = this.#items.filter((item) => item.n.toLowerCase().includes(q));
    hit.sort((a, b) => {
      const pa = a.n.toLowerCase().startsWith(q) ? 0 : 1;
      const pb = b.n.toLowerCase().startsWith(q) ? 0 : 1;
      return pa - pb || a.n.localeCompare(b.n);
    });
    return hit.slice(0, limit);
  }

  /** 读 demo/manifest.json + 各集明细 + 收藏列表 */
  get sets() { return this.#sets; }
  get stamp() { return this.#stamp; }

  /** 拉一遍分集索引与收藏列表 —— 动画都在这份索引里，一次请求就够 */
  async #fetchAll() {
    // 两个请求互不依赖，一起发出去，别排队
    const [index, collectItems] = await Promise.all([
      fetch(SETS_URL, { cache: 'no-store' }).then((res) => res.json()),
      fetchCollect(),
    ]);

    const demoSets = (index.sets || []).map((set) => ({
      id: set.dir,
      label: set.label || set.dir,
      parent: set.parent || '',
      count: set.count || 0,
      total: set.total ?? set.count ?? 0,
    }));

    const root = index.root || '';
    const demoItems = (index.items || []).map((item) => ({
      ...item,
      base: `${DEMO_ROOT}/${item.s}`,
      p: `demo/${item.s}/${fileOf(item)}`,
      ap: absolute(root, `${item.s}/${fileOf(item)}`),
    }));

    return { demoSets, demoItems, collectItems, stamp: index.generatedAt || '' };
  }

  /** 默认分集：优先上次选的，否则选动画最多的那一集 */
  #defaultSet(demoSets) {
    let saved = '';
    try { saved = localStorage.getItem('lp-set') || ''; } catch { /* 忽略 */ }
    if (saved && (saved === 'collect' || demoSets.some((s) => s.id === saved))) return saved;

    const biggest = [...demoSets].sort((a, b) => b.total - a.total || a.id.localeCompare(b.id))[0];
    return biggest?.id ?? 'collect';
  }

  /** 写入数据并就地更新网格 */
  #commit({ demoSets, demoItems, collectItems, stamp = '' }) {
    this.#stamp = stamp;
    this.#collected = new Set(collectItems.map((item) => item.n));
    this.#sets = [{ id: 'collect', label: '收藏', parent: '', count: collectItems.length, total: collectItems.length }, ...demoSets];
    this.#items = [...demoItems, ...collectItems];

    this.#index();
    $('library-count').textContent = String(this.#items.length);
    $('empty').hidden = true;
    this.#renderChips();
    this.#patchCells();
    this.applyFilter({ keepScroll: true });
    if (this.#selecting) this.#syncPicked();
  }

  async mount() {
    let data;
    try {
      data = await this.#fetchAll();
    } catch {
      return false;
    }
    if (!data.demoItems.length) return false;
    this.#filter.path = this.#defaultSet(data.demoSets);
    this.#commit(data);
    return true;
  }

  /** 索引变动后重新拉取，保留当前分集与滚动位置；正在拉的话就一起等它 */
  refresh() {
    if (this.#inflight) return this.#inflight;
    const task = this.#load(++this.#seq);
    const wrapped = task.finally(() => {
      if (this.#inflight === wrapped) this.#inflight = null;
    });
    this.#inflight = wrapped;
    return wrapped;
  }

  async #load(token) {
    const data = await this.#fetchAll();
    if (token !== this.#seq) return; // 更晚的那次已经接手
    const keep = this.#filter.path;
    if (keep !== 'collect' && !data.demoSets.some((set) => set.id === keep)) {
      this.#filter.path = this.#defaultSet(data.demoSets);
    }
    this.#commit(data);
  }

  /** 手上这一次刷新跑完 —— 推送到达时先等它，免得同一份索引拉两遍 */
  idle() {
    return this.#inflight || Promise.resolve();
  }

  #index() {
    this.#byKey = new Map(this.#items.map((item) => [keyOf(item), item]));
    this.#byName = new Map();
    // 同名时 demo 优先，深链只认名字也能落到原文件
    this.#items.forEach((item) => {
      if (!this.#byName.has(item.n)) this.#byName.set(item.n, item);
    });
  }

  /** 子集 */
  #children(id) { return this.#sets.filter((set) => set.parent === id); }

  #chip({ id, label, total = 0 }, active) {
    const on = id === active;
    return `<button class="chip${on ? ' is-on' : ''}" data-path="${esc(id)}" role="tab" aria-selected="${on}">${esc(label)}<span>${total}</span></button>`;
  }

  /** 一级一行；当前路径每多一层带子集的父级，就再补一行（父级自己那格就是「全部」） */
  #renderChips() {
    // 分集行可以横向滚动，重画完要把它滚回原处，否则收藏一下整行会跳回开头
    const scrolls = [...this.#chips.children].map((row) => row.scrollLeft);
    const path = this.#filter.path;
    const chain = path === 'collect' ? ['collect'] : path.split('/');
    const rows = [
      this.#sets
        .filter((set) => !set.parent)
        .map((set) => this.#chip(set, chain[0]))
        .join(''),
    ];

    for (let i = 0; i < chain.length; i++) {
      const kids = this.#children(chain.slice(0, i + 1).join('/'));
      if (!kids.length) break;
      // 停在父级时，子行不高亮任何一格 —— 父级那格已经是整棵子树
      const active = chain[i + 1] ? chain.slice(0, i + 2).join('/') : '';
      rows.push(kids.map((set) => this.#chip(set, active)).join(''));
    }

    this.#chips.innerHTML = rows
      .map((html, i) => `<div class="chips${i ? ' chips--sub' : ''}" role="tablist">${html}</div>`)
      .join('');

    if (scrolls.some(Boolean)) {
      [...this.#chips.children].forEach((row, i) => {
        if (scrolls[i]) row.scrollLeft = scrolls[i];
      });
    }
  }

  goPath(id) {
    this.stopSelect();
    this.#filter.path = id;
    try { localStorage.setItem('lp-set', id); } catch { /* 隐私模式忽略 */ }
    this.#renderChips();
    this.applyFilter();
  }

  /** 一格的外壳；只有新建的格子才会走到这里，入场动画因此只播放一次 */
  #cellHTML(item, i) {
    const marked = this.#collected.has(item.n) ? ' is-collected' : '';
    // 在 _ 后插入 <wbr>，长名字优先在词根处折行
    const label = esc(item.n).replace(/_/g, '_<wbr>');
    return (
      `<button class="cell${marked}" role="option" aria-selected="false" data-key="${esc(keyOf(item))}" ` +
      `data-path="${esc(item.s)}" style="animation-delay:${Math.min(i, 40) * 5}ms">` +
      `<span class="cell__box"><span class="thumb"></span><span class="cell__tick"></span></span>` +
      `<span class="cell__name">${label}</span></button>`
    );
  }

  #makeCell(item, i) {
    const box = document.createElement('div');
    box.innerHTML = this.#cellHTML(item, i);
    return box.firstElementChild;
  }

  /**
   * 就地更新网格：按 key 对齐，只新建缺的、挪动位置变了的、删掉没了的。
   * 留在原位的格子还是原来那个节点 —— 里面的 Lottie 实例不会被销毁重建，
   * 所以收藏、删除都不会闪，正在播的动画也不会从头再来。
   */
  #patchCells() {
    // 首次渲染上千格：一次性拼字符串再插入，比逐个造节点快一个数量级
    if (!this.#cells.size && !this.#root.firstElementChild) {
      this.#root.innerHTML = this.#items.map((item, i) => this.#cellHTML(item, i)).join('');
      this.#cells = new Map([...this.#root.children].map((cell) => [cell.dataset.key, cell]));
      this.#cells.forEach((cell) => this.#observe(cell));
      return;
    }

    const alive = new Set();
    let cursor = this.#root.firstElementChild;

    this.#items.forEach((item, i) => {
      const key = keyOf(item);
      alive.add(key);

      let cell = this.#cells.get(key);
      let fresh = false;

      if (cell) {
        // 同一个文件：只同步「已收藏」这条边，别动里面的播放器
        const marked = this.#collected.has(item.n);
        if (cell.classList.contains('is-collected') !== marked) cell.classList.toggle('is-collected', marked);
      } else {
        cell = this.#makeCell(item, i);
        this.#cells.set(key, cell);
        fresh = true;
      }

      // 已在位就把光标推一格；顺序没变时这里什么都不会发生
      if (cell === cursor) cursor = cursor.nextElementSibling;
      else this.#root.insertBefore(cell, cursor);

      if (fresh) this.#observe(cell);
    });

    for (const [key, cell] of this.#cells) {
      if (alive.has(key)) continue;
      this.#release(key);
      this.#unobserve(cell);
      cell.remove();
      this.#cells.delete(key);
      if (this.#active === key) this.#active = '';
    }
  }

  /** 两个观察器一起挂：一个管「提前建好」，一个管「真在不在看」 */
  #observe(cell) {
    const box = cell.querySelector('.cell__box');
    this.#observer.observe(box);
    this.#onscreen.observe(box);
  }

  #unobserve(cell) {
    const box = cell.querySelector('.cell__box');
    this.#observer.unobserve(box);
    this.#onscreen.unobserve(box);
  }

  /** 收藏 / 取消收藏：只重拉收藏列表，网格就地更新 */
  async reload() {
    const token = ++this.#seq;
    const collectItems = await fetchCollect();
    if (token !== this.#seq) return;
    this.#commit({
      demoSets: this.#sets.slice(1),
      demoItems: this.#items.filter((item) => item.s !== 'collect'),
      collectItems,
      stamp: this.#stamp, // 收藏不影响素材索引，别把时间戳弄丢
    });
  }

  setQuery(query) {
    this.stopSelect();
    this.#filter.query = query;
    this.applyFilter();
  }

  applyFilter({ keepScroll = false } = {}) {
    const list = this.filtered;
    const visible = new Set(list.map((item) => keyOf(item)));
    this.#cells.forEach((cell, key) => { cell.hidden = !visible.has(key); });

    const query = this.#filter.query.trim();
    this.#empty.hidden = list.length > 0;
    this.#empty.textContent =
      this.#filter.path === 'collect' && !query
        ? '收藏还是空的：在任意动画上右键 → 收藏'
        : '没有匹配的动画';

    if (!keepScroll) this.#sheet.scrollTop = 0;
  }

  find(name) { return this.#byName.get(name); }
  isCollected(name) { return this.#collected.has(name); }
  findByKey(key) { return this.#byKey.get(key); }

  setActive(key, { scroll = true } = {}) {
    if (this.#active === key) return;
    const prev = this.#cells.get(this.#active);
    prev?.classList.remove('is-active');
    prev?.setAttribute('aria-selected', 'false');

    const cell = this.#cells.get(key);
    cell?.classList.add('is-active');
    cell?.setAttribute('aria-selected', 'true');
    this.#active = key;

    if (cell?.hidden) {
      this.#filter = { path: cell.dataset.path, query: '' };
      $('search').value = '';
      this.goPath(cell.dataset.path);
    }
    if (scroll) cell?.scrollIntoView({ block: 'nearest' });
  }

  clearActive() {
    if (!this.#active) return;
    this.#cells.get(this.#active)?.classList.remove('is-active');
    this.#active = '';
  }

  /* ── 批量选择：右键那一格当作第一格，之后点谁选谁 ── */
  get selecting() { return this.#selecting; }

  startSelect(key) {
    this.#selecting = true;
    this.#picked.clear();
    if (key && this.#byKey.has(key)) this.#picked.add(key);
    this.#root.classList.add('is-selecting');
    this.#syncPicked();
  }

  stopSelect() {
    if (!this.#selecting) return;
    this.#selecting = false;
    this.#picked.clear();
    this.#root.classList.remove('is-selecting');
    this.#cells.forEach((cell) => cell.classList.remove('is-picked'));
    this.#onSelect(0, 0);
  }

  /** 全选当前视图里看得见的那些 */
  pickAll() {
    this.#picked.clear();
    this.#cells.forEach((cell, key) => {
      if (!cell.hidden) this.#picked.add(key);
    });
    this.#syncPicked();
  }

  pickedItems() {
    return [...this.#picked].map((key) => this.#byKey.get(key)).filter(Boolean);
  }

  #togglePick(key) {
    if (this.#picked.has(key)) this.#picked.delete(key);
    else this.#picked.add(key);
    this.#syncPicked();
  }

  #syncPicked() {
    let visible = 0;
    this.#cells.forEach((cell, key) => {
      if (!cell.hidden) visible += 1;
      cell.classList.toggle('is-picked', this.#picked.has(key));
    });
    this.#onSelect(this.#picked.size, visible);
  }

  /** 弹窗打开时省电 / 切主题前停帧 */
  setRunning(on) {
    if (this.#running === on) return;
    this.#running = on;

    if (!on) {
      this.#pausedAt = performance.now();
      if (this.#raf) cancelAnimationFrame(this.#raf);
      this.#raf = 0;
      return;
    }
    const gap = this.#pausedAt ? performance.now() - this.#pausedAt : 0;
    this.#playing.forEach((entry) => { entry.t0 += gap; });
    this.#pausedAt = 0;
    this.#run();
  }

  /* ── 懒加载：进视口才建实例，滚出即销毁 ── */
  #onIntersect(entries) {
    entries.forEach((entry) => {
      const cell = entry.target.closest('.cell');
      if (!cell) return;
      if (entry.isIntersecting) this.#acquire(cell);
      else this.#release(cell.dataset.key);
    });
  }

  #acquire(cell) {
    const key = cell.dataset.key;
    if (this.#playing.has(key)) return;

    if (this.#playing.size >= MAX_CELLS) {
      // 满了就挤掉一个屏幕外的：看得见的永远优先，绝不把要看的格子放进队列干等
      const victim = [...this.#playing.keys()].find((k) => !this.#visible.has(k));
      if (!victim) return;
      this.#release(victim);
    }
    this.#create(cell);
  }

  #create(cell) {
    const key = cell.dataset.key;
    const item = this.#byKey.get(key);
    const holder = cell.querySelector('.thumb');
    if (!item || !holder) return;

    // 尺寸交给 CSS：格子是正方形，画布按 preserveAspectRatio / max-width 自己居中
    // —— 不在这里读 clientWidth，省掉每建一格就强制一次布局

    // 图片：一张 <img> 就够，没有播放实例要维护
    if (item.t === 'image') {
      const img = new Image();
      img.decoding = 'async';
      img.alt = '';
      img.addEventListener('error', () => this.#release(key), { once: true });
      img.src = `${item.base}/${fileOf(item)}`;
      holder.append(img);
      this.#playing.set(key, { anim: null, img, ready: true, t0: 0 });
      return;
    }

    if (!window.lottie) return;

    try {
      const anim = window.lottie.loadAnimation({
        container: holder,
        // 网格里几十个同时转：canvas 一次画完就行，SVG 每帧都要改一堆属性，
        // 实测同一屏 35 个动画，CPU 差不多是一半。弹窗那边仍用 SVG，放大也清晰。
        renderer: 'canvas',
        loop: false,
        autoplay: false,
        path: `${item.base}/${fileOf(item)}`,
        rendererSettings: {
          preserveAspectRatio: 'xMidYMid meet',
          // 不要开 progressiveLoad：它和 canvas 渲染器撞在一起会给带预合成的动画抛 error，
          // 那一格就再也画不出来。整份数据一次读完反而更稳，实例本来也是滚出去就销毁。
          clearCanvas: true,
          dpr: Math.min(window.devicePixelRatio || 1, 2), // 超过 2 倍只是在烧像素
        },
      });
      const entry = { anim, box: holder, t0: performance.now(), ready: false };
      this.#playing.set(key, entry);
      this.#resizer.observe(holder);

      const settle = () => {
        anim.removeEventListener('loaded', settle);
        anim.removeEventListener('DOMLoaded', settle);
        if (anim.isDestroyed) return;
        entry.ready = true;
        entry.t0 = performance.now();
        this.#paint(key, entry); // 先画一帧，别让人对着空画布等下一个节拍
        this.#run();
      };
      anim.addEventListener('loaded', settle);
      anim.addEventListener('DOMLoaded', settle);
      // 已经画出来的动画偶尔也会补发 error（缺资源、特效不支持），别因此把整格拆了
      anim.addEventListener('error', () => {
        if (!entry.ready) this.#release(key);
      });
    } catch {
      this.#release(key);
    }
  }

  #release(key) {
    this.#visible.delete(key);
    const entry = this.#playing.get(key);
    if (!entry) return;
    if (entry.box) this.#resizer.unobserve(entry.box);
    if (entry.anim) {
      try {
        if (!entry.anim.isDestroyed) entry.anim.destroy();
      } catch { /* noop */ }
    }
    entry.img?.remove();
    this.#playing.delete(key);
  }

  /** 把某一格画到时间轴上该在的那一帧（回放、可见、刚加载完都走这里） */
  #paint(key, entry, now = performance.now()) {
    const { anim } = entry;
    if (!anim || !entry.ready || anim.isDestroyed) return;
    const total = anim.totalFrames || 1;
    const fps = anim.frameRate || 60;
    anim.goToAndStop((((now - entry.t0) / 1000) * fps) % total, true);
  }

  /** 一个 rAF 驱动全部网格动画，30fps 手动步进 —— 几十格同屏也不卡 */
  #run() {
    if (this.#raf || !this.#running || !this.#animated()) return;

    this.#lastTick = 0;
    const tick = (now) => {
      this.#raf = 0;
      if (!this.#running || !this.#animated()) return;
      if (now - this.#lastTick >= 1000 / CELL_FPS) {
        this.#lastTick = now;
        this.#playing.forEach((entry, key) => {
          if (!this.#visible.has(key)) return;
          this.#paint(key, entry, now);
        });
      }
      this.#raf = requestAnimationFrame(tick);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  /** 同屏只剩图片、或者动画都在屏幕外时就不必转 rAF 了 */
  #animated() {
    for (const [key, entry] of this.#playing) {
      if (entry.anim && this.#visible.has(key)) return true;
    }
    return false;
  }
}

/* ═══════════════ 装配 ═══════════════ */
const modal = $('modal');
const stage = $('stage');
const frame = $('stage-frame');
const player = new MediaPlayer($('player'));
const loader = new FileLoader({ input: $('file-input') });

const controls = new Controls({
  player,
  stage,
  els: {
    play: $('play'),
    prev: $('prev'),
    next: $('next'),
    seek: $('seek'),
    timeCur: $('time-cur'),
    timeTotal: $('time-total'),
    speed: $('speed'),
    loop: $('loop'),
    swatches: $('swatches'),
    bgColor: $('bg-color'),
    fit: $('fit'),
    transport: $('transport'),
    metaName: $('meta-name'),
    metaPath: $('meta-path'),
    metaStats: $('meta-stats'),
    stage,
  },
});

const gallery = new Gallery({ onPick: (key) => openModal(key), onSelect: syncBulk });

/* ── 弹窗 + 历史路由 ── */
let currentKey = '';
let currentName = '';

const parseHash = () => {
  const m = location.hash.match(/^#\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : '';
};

function showModalUI() {
  if (!modal.hidden) return;
  modal.hidden = false;
  gallery.setRunning(false);
  $('viewer-close').focus({ preventScroll: true });
}

function hideModalUI() {
  if (modal.hidden) return;
  modal.hidden = true;
  player.destroy();
  controls.setDisabled(true);
  gallery.setRunning(true);
  document.title = 'Lottie Preview';
  document.querySelector(`.cell[data-key="${currentKey}"]`)?.focus({ preventScroll: true });
}

/** 从网格点开：压一条历史，后退即可回到网格 */
function openModal(key) {
  if (modal.hidden) {
    showModalUI();
    history.pushState({ key }, '', `#/${encodeURIComponent(gallery.findByKey(key)?.n || '')}`);
  } else if (key === currentKey) {
    toast('已经在看这个动画了');
    return;
  } else {
    history.replaceState({ key }, '', `#/${encodeURIComponent(gallery.findByKey(key)?.n || '')}`);
  }
  loadDemo(key);
}

/** 关闭：有历史就退一格；深链直接进入的（root 标记）只清地址 */
function closeModal() {
  if (modal.hidden) return;
  const state = history.state;
  if (state && state.key && !state.root) {
    history.back();
    return;
  }
  hideModalUI();
  history.replaceState(null, '', location.pathname);
}

window.addEventListener('popstate', () => {
  const item = gallery.find(parseHash());
  const key = history.state?.key || (item ? keyOf(item) : '');
  if (!key || !gallery.findByKey(key)) {
    hideModalUI();
    return;
  }
  showModalUI();
  loadDemo(key, { scroll: false });
});

$('viewer-close').addEventListener('click', closeModal);
$('modal-scrim').addEventListener('click', closeModal);

/* ── 载入 ── */
let scrollOnNextLoad = true;
let pendingKey = '';

function loadDemo(key, { scroll = true } = {}) {
  const item = gallery.findByKey(key);
  if (!item) return;
  scrollOnNextLoad = scroll;
  pendingKey = key;
  loader.loadUrl(`${item.base}/${fileOf(item)}`, {
    name: item.n,
    source: item.ap || item.p,
    bytes: item.b,
    kind: item.t,
  });
}

loader.addEventListener('load', (e) => {
  const { kind, animationData, url, name, source, bytes } = e.detail;
  if (modal.hidden) showModalUI(); // 拖入本地文件时也要弹出预览
  player.load({ kind, animationData, url, name, source, bytes });
  currentKey = pendingKey;
  pendingKey = '';
  currentName = name;
  if (!modal.hidden) {
    if (currentKey) gallery.setActive(currentKey, { scroll: scrollOnNextLoad });
    else gallery.clearActive();
  }
  document.title = 'Lottie Preview';
});

loader.addEventListener('error', (e) => toast(e.detail.message, 'error'));
loader.addEventListener('info', (e) => toast(e.detail.message));

/* ── 舞台尺寸 ── */
function layout() {
  const meta = player.meta;
  if (!meta || !meta.width || !meta.height) {
    frame.style.width = '';
    frame.style.height = '';
    return;
  }
  const pad = controls.fit === 'cover' ? 0 : 48;
  const availW = Math.max(48, stage.clientWidth - pad);
  const availH = Math.max(48, stage.clientHeight - pad);
  const scale = controls.fit === 'cover'
    ? Math.max(availW / meta.width, availH / meta.height)
    : Math.min(availW / meta.width, availH / meta.height);

  frame.style.width = `${(meta.width * scale).toFixed(1)}px`;
  frame.style.height = `${(meta.height * scale).toFixed(1)}px`;
}

player.addEventListener('ready', layout);
player.addEventListener('error', (e) => toast(e.detail.message, 'error'));
new ResizeObserver(layout).observe(stage);

controls.addEventListener('nav', (e) => navigate(e.detail.dir));
controls.addEventListener('fit', layout);

$('meta-path').addEventListener('click', () => {
  const item = gallery.findByKey(currentKey);
  if (item) copyText(item.ap || item.p);
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制');
  } catch {
    toast('复制失败，请检查浏览器权限', 'error');
  }
}

function navigate(dir) {
  const list = gallery.filtered;
  if (!list.length) return;
  const index = list.findIndex((item) => keyOf(item) === currentKey);
  const next = list[(index + dir + list.length) % list.length] ?? list[0];
  const key = `${next.s}/${next.n}`;
  history.replaceState({ key }, '', `#/${encodeURIComponent(next.n)}`);
  loadDemo(key);
}

/* ── 右键菜单 ── */
const menu = $('menu');
let menuKey = '';

let menuOpenedAt = 0;

function openMenu(x, y, item) {
  const toggle = menu.querySelector('.menu__item');
  const collected = gallery.isCollected(item.n);
  toggle.textContent = collected ? '取消收藏' : '收藏';
  toggle.dataset.act = collected ? 'uncollect' : 'collect';
  menu.hidden = false;
  menuOpenedAt = performance.now();
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - rect.width - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - rect.height - 8)}px`;
  menu.querySelector('.menu__item:not([hidden])')?.focus({ preventScroll: true });
}

// 打开瞬间浏览器可能补发一次 scroll（右键定位引起），给 200ms 宽限期，避免菜单一闪就没
function closeMenu(force = false) {
  if (!force && performance.now() - menuOpenedAt < 200) return;
  menu.hidden = true;
}

$('gallery').addEventListener('contextmenu', (e) => {
  const cell = e.target.closest('.cell');
  if (!cell) return;
  e.preventDefault();
  if (gallery.selecting) return; // 已经在选，就别再叠一层菜单
  const item = gallery.findByKey(cell.dataset.key);
  if (!item) return;
  menuKey = cell.dataset.key;
  openMenu(e.clientX, e.clientY, item);
});

menu.addEventListener('click', async (e) => {
  const btn = e.target.closest('.menu__item');
  if (!btn) return;
  const item = gallery.findByKey(menuKey);
  closeMenu(true);
  if (!item) return;

  if (btn.dataset.act === 'collect') await collect(item);
  if (btn.dataset.act === 'uncollect') await uncollect(item);
  if (btn.dataset.act === 'copy') await copyFile(item);
  if (btn.dataset.act === 'bulk') startBulk(menuKey);
  if (btn.dataset.act === 'delete') askDelete([item]);
});

/** 收藏：服务端把文件复制到收藏目录 */
async function collect(item) {
  try {
    const res = await fetch(COLLECT_API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: item.p }),
    });
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    toast(`已收藏 → ${data.path}`);
    await gallery.reload();
  } catch {
    toast('收藏失败：写入文件需要 node main/server.mjs 启动', 'error');
  }
}

/** 取消收藏：删掉收藏目录里的那份 */
async function uncollect(item) {
  try {
    const res = await fetch('/api/uncollect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: item.p }),
    });
    if (!res.ok) throw new Error(String(res.status));
    toast(`已取消收藏 ${item.n}`);
    await gallery.reload();
  } catch {
    toast('取消收藏失败：需要 node main/server.mjs 启动', 'error');
  }
}

/* ── 删除：先确认，再让服务端删文件（单个和批量同一条路） ── */
const confirmDlg = $('confirm');
let pendingDelete = [];

function askDelete(items) {
  if (!items.length) return;
  pendingDelete = items;

  const one = items.length === 1;
  const names = items.map((item) => fileOf(item));
  $('confirm-title').textContent = one ? '删除这个文件？' : `删除这 ${items.length} 个文件？`;
  $('confirm-name').textContent =
    names.length > 8 ? `${names.slice(0, 8).join('、')} 等 ${names.length} 个` : names.join('、');
  $('confirm-path').hidden = !one;
  if (one) $('confirm-path').textContent = items[0].ap || items[0].p;
  $('confirm-hint').textContent = one
    ? '会从磁盘上直接删除，无法撤销。'
    : `会从磁盘上直接删除这 ${items.length} 个文件，无法撤销。`;

  confirmDlg.showModal();
}

function closeConfirm() {
  pendingDelete = [];
  confirmDlg.close();
}

$('confirm-cancel').addEventListener('click', closeConfirm);
confirmDlg.addEventListener('click', (e) => {
  if (e.target === confirmDlg) closeConfirm();
});

$('confirm-ok').addEventListener('click', async () => {
  const items = pendingDelete;
  closeConfirm();
  if (items.length) await removeItems(items);
});

async function removeItems(items) {
  exitBulk(); // 删完这批，选择模式也就没意义了
  try {
    const res = await fetch('/api/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: items.map((item) => item.p) }),
    });
    if (!res.ok) throw new Error(String(res.status));

    const data = await res.json().catch(() => ({}));
    const done = data.deleted?.length ?? items.length;
    const failed = data.failed?.length ?? 0;
    const label = items.length === 1 ? fileOf(items[0]) : `${done} 个文件`;

    lastManualRefresh = performance.now();
    toast(failed ? `已删除 ${label}，${failed} 个没删掉` : `已删除 ${label}`, failed ? 'error' : 'info');
    await gallery.refresh();
  } catch {
    toast('删除失败：需要 node main/server.mjs 启动', 'error');
  }
}

/* ── 批量选择工具条 ── */
const bulkEl = $('bulk');
const bulkCount = $('bulk-count');
const bulkDelete = $('bulk-delete');

/** 选中数一变就刷新这条：0 个时给一句引导，别让人对着空条发呆 */
function syncBulk(count) {
  bulkEl.hidden = !gallery.selecting;
  bulkCount.textContent = count ? `已选 ${count} 个` : '点格子选择';
  bulkDelete.disabled = count === 0;
}

function startBulk(key) {
  gallery.startSelect(key);
  syncBulk(gallery.pickedItems().length);
}

function exitBulk() {
  gallery.stopSelect();
  bulkEl.hidden = true;
}

$('bulk-all').addEventListener('click', () => gallery.pickAll());
$('bulk-delete').addEventListener('click', () => askDelete(gallery.pickedItems()));
$('bulk-cancel').addEventListener('click', exitBulk);

/** 复制：把文件放进系统剪贴板（Windows 的「复制文件」），失败时按需退回另存 */
async function copyFile(item, { fallback = true } = {}) {
  const bail = async () => {
    if (!fallback) {
      toast('复制失败：需要 node main/server.mjs 启动', 'error');
      return;
    }
    await saveFile(item);
  };

  try {
    const res = await fetch(COPY_API, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: item.p }),
    });

    if (res.ok) {
      toast(`已复制 ${fileOf(item)}，可直接 Ctrl+V 粘贴`);
      return;
    }
    if (res.status !== 501 && res.status !== 404) {
      const data = await res.json().catch(() => ({}));
      if (data.error) console.warn('剪贴板接口:', data.error, data.detail || '');
    }
    await bail();
  } catch {
    await bail();
  }
}

/** 鼠标停在格子上时 Ctrl+C 就是右键的「复制」：走同一个接口，把文件本身放进剪贴板 */
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
  if (e.key.toLowerCase() !== 'c') return;
  if (!modal.hidden) return; // 弹窗里留给系统复制文本
  if (!(e.target instanceof HTMLElement) || e.target.matches('input, select, textarea') || e.target.isContentEditable) return;
  if (String(getSelection() || '').trim()) return; // 有选中文字就别抢

  const cell = document.querySelector('.cell:hover');
  if (!cell) return;
  const item = gallery.findByKey(cell.dataset.key);
  if (!item) return;

  e.preventDefault();
  copyFile(item, { fallback: false }); // 按键不该弹保存对话框，失败就直说
});

/** 没有服务端剪贴板时的退路：保存对话框 / 下载 */
const PICKER_TYPE = {
  json: ['Lottie JSON', 'application/json'],
  svg: ['SVG 图片', 'image/svg+xml'],
  png: ['PNG 图片', 'image/png'],
  jpg: ['JPEG 图片', 'image/jpeg'],
  jpeg: ['JPEG 图片', 'image/jpeg'],
  gif: ['GIF 图片', 'image/gif'],
  webp: ['WebP 图片', 'image/webp'],
};

async function saveFile(item) {
  const file = fileOf(item);
  const ext = item.x || 'json';
  const [label, mime] = PICKER_TYPE[ext] || ['文件', 'application/octet-stream'];
  try {
    const blob = await (await fetch(`${item.base}/${file}`)).blob();

    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: file,
          types: [{ description: label, accept: { [mime]: [`.${ext}`] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        toast(`已另存为 ${handle.name}`);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }

    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = file;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`已保存 ${file} 到下载目录`);
  } catch {
    toast('复制失败', 'error');
  }
}

document.addEventListener('click', (e) => {
  if (!menu.hidden && !e.target.closest('#menu')) closeMenu(true);
});
window.addEventListener('blur', closeMenu);
window.addEventListener('scroll', closeMenu, true);
window.addEventListener('resize', closeMenu);

/* ── 搜索建议 ── */
const searchInput = $('search');
const suggest = $('suggest');
let suggestList = [];
let suggestIdx = -1;

function hideSuggest() {
  if (suggest.hidden) return;
  suggest.hidden = true;
  suggestList = [];
  suggestIdx = -1;
  searchInput.setAttribute('aria-expanded', 'false');
}

function markMatch(name, query) {
  const q = query.trim();
  const i = name.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0 || !q) return name;
  return `${name.slice(0, i)}<mark>${name.slice(i, i + q.length)}</mark>${name.slice(i + q.length)}`;
}

function renderSuggest(query) {
  const items = gallery.suggest(query);
  if (!query.trim() || !items.length) return hideSuggest();

  suggestList = items;
  suggestIdx = -1;
  suggest.innerHTML = items
    .map(
      (item, i) => `
      <button class="suggest__item" role="option" data-idx="${i}">
        <span class="suggest__name">${markMatch(item.n, query)}</span>
        <span class="suggest__meta">${item.s === 'collect' ? '收藏' : esc(item.s.replace(/\//g, ' › '))} · ${item.w}×${item.h}</span>
      </button>`
    )
    .join('');
  suggest.hidden = false;
  searchInput.setAttribute('aria-expanded', 'true');
}

function highlightSuggest(index) {
  suggestIdx = index;
  [...suggest.children].forEach((el, i) => el.classList.toggle('is-active', i === index));
  suggest.children[index]?.scrollIntoView({ block: 'nearest' });
}

searchInput.addEventListener('keydown', (e) => {
  if (suggest.hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const delta = e.key === 'ArrowDown' ? 1 : -1;
    highlightSuggest((suggestIdx + delta + suggestList.length) % suggestList.length);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const item = suggestList[suggestIdx >= 0 ? suggestIdx : 0];
    if (item) {
      hideSuggest();
      searchInput.blur();
      openModal(keyOf(item));
    }
  } else if (e.key === 'Escape') {
    hideSuggest();
    searchInput.blur();
  }
});

searchInput.addEventListener('focus', () => {
  if (searchInput.value.trim()) renderSuggest(searchInput.value);
});
searchInput.addEventListener('blur', () => setTimeout(hideSuggest, 120));

// 按住不让输入框失焦，点击后再执行
suggest.addEventListener('mousedown', (e) => e.preventDefault());
suggest.addEventListener('click', (e) => {
  const btn = e.target.closest('.suggest__item');
  if (!btn) return;
  const item = suggestList[Number(btn.dataset.idx)];
  if (!item) return;
  hideSuggest();
  searchInput.blur();
  openModal(keyOf(item));
});

let searchTimer = 0;
searchInput.addEventListener('input', (e) => {
  const value = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    gallery.setQuery(value);
    renderSuggest(value);
  }, 110);
});

/* ── 快捷键 ── */
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  const typing = t instanceof HTMLElement && (t.matches('input, select, textarea') || t.isContentEditable);

  if (e.key === 'Escape' && !menu.hidden) {
    closeMenu(true);
    return;
  }

  if (typing) {
    if (e.key === 'Escape') t.blur();
    return;
  }

  if (confirmDlg.open) return; // 确认框开着时交给它自己处理 Esc

  if (modal.hidden) {
    if (e.key === 'Escape') {
      if (gallery.selecting) exitBulk();
      else toggleHelp(false);
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && gallery.selecting) {
      const items = gallery.pickedItems();
      if (items.length) {
        e.preventDefault();
        askDelete(items);
      }
      return;
    }
    if (e.key === '?') toggleHelp($('help-pop').hidden);
    return;
  }

  switch (e.key) {
    case ' ':
    case 'Spacebar':
      e.preventDefault();
      player.toggle();
      break;
    case 'ArrowLeft':
      e.preventDefault();
      player.step(e.shiftKey ? -10 : -1);
      break;
    case 'ArrowRight':
      e.preventDefault();
      player.step(e.shiftKey ? 10 : 1);
      break;
    case 'Home':
      e.preventDefault();
      player.pause();
      player.seekFrame(0);
      break;
    case 'End':
      e.preventDefault();
      player.pause();
      player.seekFrame(player.totalFrames - 1);
      break;
    case 'k':
    case 'K':
      navigate(-1);
      break;
    case 'j':
    case 'J':
      navigate(1);
      break;
    case 'Escape':
      if (!$('help-pop').hidden) toggleHelp(false);
      else closeModal();
      break;
  }
});

/* ── 帮助 ── */
$('help-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  toggleHelp($('help-pop').hidden);
});
$('help-close').addEventListener('click', () => toggleHelp(false));
document.addEventListener('click', (e) => {
  if ($('help-pop').hidden) return;
  if (e.target.closest('#help-pop, #help-btn')) return;
  toggleHelp(false);
});

function toggleHelp(show) {
  $('help-pop').hidden = !show;
  $('help-btn').setAttribute('aria-expanded', String(show));
}

/* 主题切换：先停帧，换完再跑，避免几十个动画同时重绘卡住 */
themeBtn.addEventListener('click', () => {
  if (themeBtn.disabled) return;
  themeBtn.disabled = true;
  gallery.setRunning(false);

  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  setTheme(next);

  setTimeout(() => {
    gallery.setRunning(true);
    themeBtn.disabled = false;
  }, 280);
});

document.addEventListener('visibilitychange', () => {
  gallery.setRunning(!document.hidden);
});

/* ── 索引变动推送：往 demo/ 里拖文件夹时自动刷新 ── */
let lastManualRefresh = 0;

async function refreshSets(info = {}) {
  await gallery.idle(); // 等手上那次刷新落地，再判断这份推送是不是已经吃过了
  if (info.generatedAt && info.generatedAt === gallery.stamp) return;

  const before = new Set(gallery.sets.map((set) => set.id));
  try {
    await gallery.refresh();
  } catch {
    return;
  }
  if (performance.now() - lastManualRefresh < 2000) return; // 自己刚删过，别重复提示
  const added = gallery.sets.filter((set) => !before.has(set.id));
  if (added.length) {
    toast(`发现新分集：${added.map((set) => `${set.label}（${set.total}）`).join('、')}`);
  } else if (info.total) {
    toast(`索引已更新：${info.sets?.length ?? '-'} 组 / ${info.total} 个`);
  }
}

function subscribeIndex() {
  if (!window.EventSource) return;
  const source = new EventSource('/api/events');
  source.addEventListener('index', (e) => {
    let info = {};
    try {
      info = JSON.parse(e.data);
    } catch { /* 忽略坏消息 */ }
    refreshSets(info);
  });
}

/* ── 启动 ── */
const LOCAL_URL = 'http://localhost:4173/main/';

async function probeServer() {
  try {
    await fetch(`${LOCAL_URL}package.json`, {
      mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(800),
    });
    return true;
  } catch {
    return false;
  }
}

async function showServerNotice() {
  $('gallery-empty').hidden = false;
  $('gallery-empty').textContent = '没有读到素材索引 · 请用本地服务器打开';
  $('empty').hidden = false;
  $('empty').innerHTML = `
    <p>素材索引没加载出来。<br>
      请在项目根目录运行 <code>node main/server.mjs</code>，或双击 <code>start.bat</code>，
      再访问 <code>http://localhost:4173/main/</code>。</p>
    <div class="empty__actions" id="empty-actions">
      <label class="btn btn--soft" for="file-input">选择本地文件</label>
    </div>`;

  if (await probeServer()) {
    document.getElementById('empty-actions')?.insertAdjacentHTML(
      'afterbegin',
      `<a class="btn btn--primary" href="${LOCAL_URL}">打开 localhost:4173/main</a>`
    );
  }
}

player.setSpeed($('speed').value);
player.setLoop(true);

if (await gallery.mount()) {
  gallery.applyFilter();
  subscribeIndex();
  const initial = parseHash();
  const item = gallery.find(initial);
  if (item) {
    const key = keyOf(item);
    history.replaceState({ key, root: true }, '', `#/${encodeURIComponent(item.n)}`);
    showModalUI();
    loadDemo(key, { scroll: false });
  }
} else {
  await showServerNotice();
}
