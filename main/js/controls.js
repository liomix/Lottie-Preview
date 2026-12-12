/**
 * controls.js
 * 把播放器状态映射到界面：播放键、进度条、速度、循环、画布背景、元信息。
 * 反向操作只调 player 的方法，自己不留「真相」。
 *
 * 对外事件：nav { dir } / fit { mode } / copy { text }
 */

const fmt = (seconds) => {
  if (!Number.isFinite(seconds)) return '0.00';
  if (seconds >= 60) {
    const m = Math.floor(seconds / 60);
    return `${m}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
  }
  return seconds.toFixed(2);
};

const fmtBytes = (bytes) => {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
};

export class Controls extends EventTarget {
  #player;
  #els;
  #stage;
  #fit = 'contain';

  constructor({ player, els, stage }) {
    super();
    this.#player = player;
    this.#els = els;
    this.#stage = stage;

    this.#bindTransport();
    this.#bindCanvas();
    this.#bindPlayer();
    this.setDisabled(true);
    this.setFit(this.#fit);
  }

  /* ── 绑定 ─────────────────────────────────────────────────── */
  #bindTransport() {
    const { play, prev, next, seek, speed, loop } = this.#els;

    play.addEventListener('click', () => this.#player.toggle());
    prev.addEventListener('click', () => this.dispatchEvent(new CustomEvent('nav', { detail: { dir: -1 } })));
    next.addEventListener('click', () => this.dispatchEvent(new CustomEvent('nav', { detail: { dir: 1 } })));

    seek.addEventListener('input', (e) => this.#player.seekFrame(Number(e.target.value)));

    speed.addEventListener('change', (e) => this.#player.setSpeed(e.target.value));

    loop.addEventListener('click', () => this.#player.setLoop(!this.#player.loop));
  }

  #bindCanvas() {
    const { swatches, bgColor, fit } = this.#els;

    swatches.addEventListener('click', (e) => {
      const btn = e.target.closest('.swatch[data-bg]');
      if (!btn) return;
      this.setBackground(btn.dataset.bg);
    });

    bgColor.addEventListener('input', (e) => this.setBackground(e.target.value));

    fit.addEventListener('click', () => this.toggleFit());
  }

  #bindPlayer() {
    const p = this.#player;

    p.addEventListener('ready', () => {
      this.setDisabled(false);
      this.setMeta(p.meta);
    });

    p.addEventListener('frame', (e) => {
      const { frame, time, duration, progress } = e.detail;
      const { seek, timeCur, timeTotal } = this.#els;
      seek.value = String(frame);
      seek.style.setProperty('--p', (progress * 100).toFixed(2));
      timeCur.textContent = fmt(time);
      timeTotal.textContent = fmt(duration);
    });

    p.addEventListener('state', (e) => this.#syncState(e.detail.state));
    p.addEventListener('loop', () => this.#syncLoop());
    p.addEventListener('error', () => this.setDisabled(true));
  }

  /* ── 状态同步 ─────────────────────────────────────────────── */
  #syncState(state) {
    const { play } = this.#els;
    const playing = state === 'playing';
    play.dataset.state = playing ? 'playing' : 'paused';
    play.setAttribute('aria-label', playing ? '暂停' : '播放');
  }

  #syncLoop() {
    const { loop } = this.#els;
    const on = this.#player.loop;
    loop.classList.toggle('is-on', on);
    loop.setAttribute('aria-pressed', String(on));
  }

  /** 载入完成后重置元信息；进度条只有动画才有量程 */
  setMeta(meta) {
    if (!meta) return;
    const { metaName, metaPath, metaStats, stage, transport } = this.#els;
    const kind = meta.kind === 'image' ? 'image' : 'lottie';

    transport.dataset.kind = kind;
    stage.dataset.loaded = 'true';
    metaName.textContent = meta.name;
    metaPath.textContent = meta.source || '本地文件';

    const stats =
      kind === 'image'
        ? [`${meta.width}×${meta.height}`, meta.ext || '图片', fmtBytes(meta.bytes)]
        : [
            `${meta.width}×${meta.height}`,
            `${meta.frameRate} fps`,
            `${fmt(meta.frames / meta.frameRate)} s`,
            `${meta.frames} 帧`,
            fmtBytes(meta.bytes),
            `${meta.layers} 层`,
          ];
    metaStats.innerHTML = stats.map((v) => `<span>${v}</span>`).join('');

    if (kind === 'lottie') {
      const { seek, timeCur, timeTotal } = this.#els;
      seek.max = String(Math.max(0, meta.frames - 1));
      seek.value = '0';
      seek.style.setProperty('--p', 0);
      timeCur.textContent = '0.00';
      timeTotal.textContent = fmt(meta.frames / meta.frameRate);
    }

    this.#syncState(this.#player.state);
    this.#syncLoop();
  }

  setDisabled(disabled) {
    this.#els.transport.dataset.disabled = String(disabled);
    if (disabled) this.#els.stage.dataset.loaded = 'false';
  }

  /* ── 画布 ─────────────────────────────────────────────────── */
  setBackground(value) {
    const { stage, swatches, bgColor } = this.#els;
    const isChecker = value === 'checker';

    stage.dataset.bg = isChecker ? 'checker' : 'color';
    if (!isChecker) {
      stage.style.setProperty('--stage-bg', value);
      bgColor.value = value;
    }

    swatches.querySelectorAll('.swatch').forEach((el) => {
      const bg = el.dataset.bg;
      const on = isChecker ? bg === 'checker' : bg === undefined || bg === value;
      el.classList.toggle('is-on', on);
    });
  }

  get fit() { return this.#fit; }

  setFit(mode) {
    this.#fit = mode === 'contain' ? 'contain' : 'cover';
    this.#stage.dataset.fit = this.#fit;
    this.#els.fit.classList.toggle('is-on', this.#fit === 'cover');
    this.#els.fit.setAttribute('aria-pressed', String(this.#fit === 'cover'));
    this.#els.fit.title =
      this.#fit === 'cover' ? '当前：铺满屏幕（点击适应）' : '当前：适应画布（点击铺满）';
    this.dispatchEvent(new CustomEvent('fit', { detail: { mode: this.#fit } }));
  }

  toggleFit() {
    this.setFit(this.#fit === 'contain' ? 'cover' : 'contain');
  }
}
