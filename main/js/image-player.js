/**
 * image-player.js
 * 静态图片（SVG / PNG / JPG）在预览台上的壳：只负责摆放与元信息。
 * 对外接口和 LottiePlayer 一致 —— 于是控制坞不用知道自己在看动画还是图片。
 *
 * 事件：load / ready / state / error
 */

const extOf = (url) => String(url).split(/[?#]/)[0].replace(/^.*\./, '').toUpperCase();

export class ImagePlayer extends EventTarget {
  #el;
  #img = null;
  #meta = null;
  #state = 'idle';
  #loop = true;
  #speed = 1;

  constructor(container) {
    super();
    this.#el = container;
  }

  /* ── 只读状态：图片没有时间轴，全是常量 ── */
  get meta() { return this.#meta; }
  get state() { return this.#state; }
  get isPlaying() { return false; }
  get loop() { return this.#loop; }
  get speed() { return this.#speed; }
  get frame() { return 0; }
  get totalFrames() { return 0; }
  get frameRate() { return 0; }
  get duration() { return 0; }

  /* ── 装载 ─────────────────────────────────────────────────── */
  load({ url, name, source = '', bytes = 0 }) {
    this.destroy();

    const img = new Image();
    img.decoding = 'async';
    img.alt = name;
    img.addEventListener('load', () => {
      this.#meta = {
        kind: 'image',
        ext: extOf(url),
        name,
        source,
        bytes,
        width: img.naturalWidth,
        height: img.naturalHeight,
        frameRate: 0,
        frames: 0,
        layers: 0,
      };
      this.#state = 'paused';
      this.#emit('ready', this.snapshot());
      this.#emit('load', this.snapshot());
      this.#emit('state', { state: this.#state });
    });
    img.addEventListener('error', () => this.#fail('图片读不出来，文件可能已损坏'));
    img.src = url;

    this.#el.append(img);
    this.#img = img;
  }

  /* ── 时间轴相关的操作：图片上全是空动作 ───────────────────── */
  play() {}
  pause() {}
  toggle() {}
  stop() {}
  seekFrame() {}
  seekProgress() {}
  step() {}

  setSpeed(speed) {
    this.#speed = speed;
    this.#emit('speed', { speed: this.#speed });
  }

  setLoop(loop) {
    this.#loop = Boolean(loop);
    this.#emit('loop', { loop: this.#loop });
  }

  /* ── 销毁 ─────────────────────────────────────────────────── */
  destroy() {
    this.#img?.remove();
    this.#img = null;
    this.#el.innerHTML = '';
    this.#meta = null;
    this.#state = 'idle';
  }

  snapshot() {
    return {
      ...this.#meta,
      duration: 0,
      frame: 0,
      totalFrames: 0,
      progress: 0,
      state: this.#state,
      speed: this.#speed,
      loop: this.#loop,
    };
  }

  /* ── 内部 ─────────────────────────────────────────────────── */
  #fail(message) {
    this.#state = 'error';
    this.#emit('error', { message });
    this.#emit('state', { state: this.#state });
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
