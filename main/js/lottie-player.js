/**
 * lottie-player.js
 * 对 lottie-web 的薄封装：只管「一个动画」的装载与播放状态，
 * 不碰任何 DOM 选择器，也不负责 UI。
 *
 *   const player = new LottiePlayer(el);
 *   player.load({ animationData, name });
 *   player.play(); player.seekFrame(42); player.setSpeed(2);
 *
 * 事件：load / ready / frame / state / complete / error
 *  detail 示例：{ frame, time, duration, progress }
 */

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export class LottiePlayer extends EventTarget {
  #el;
  #renderer;
  #anim = null;
  #raf = 0;
  #speed = 1;
  #loop = true;
  #state = 'idle';
  #meta = null;
  #autoplay = true;

  constructor(container, { renderer = 'svg' } = {}) {
    super();
    this.#el = container;
    this.#renderer = renderer;
  }

  /* ── 只读状态 ─────────────────────────────────────────────── */
  get meta() { return this.#meta; }
  get state() { return this.#state; }
  get isPlaying() { return this.#state === 'playing'; }
  get loop() { return this.#loop; }
  get speed() { return this.#speed; }
  get frame() { return this.#anim ? this.#anim.currentFrame : 0; }
  get totalFrames() { return this.#anim ? this.#anim.totalFrames : 0; }
  get frameRate() { return this.#anim ? this.#anim.frameRate : 60; }
  get duration() { return this.#anim ? this.#anim.totalFrames / this.#anim.frameRate : 0; }

  /* ── 装载 ─────────────────────────────────────────────────── */
  /**
   * @param {{animationData:object, name:string, source?:string, bytes?:number, autoplay?:boolean}} payload
   */
  load({ animationData, name, source = '', bytes = 0, autoplay = true }) {
    this.destroy();
    this.#autoplay = autoplay;
    if (!window.lottie) {
      this.#fail('lottie.min.js 未加载');
      return;
    }

    this.#meta = {
      name,
      source,
      bytes,
      width: animationData.w || 0,
      height: animationData.h || 0,
      frameRate: animationData.fr || 60,
      frames: Math.max(0, (animationData.op || 0) - (animationData.ip || 0)),
      layers: Array.isArray(animationData.layers) ? animationData.layers.length : 0,
    };

    const anim = window.lottie.loadAnimation({
      container: this.#el,
      renderer: this.#renderer,
      loop: this.#loop,
      autoplay: false,
      animationData,
      rendererSettings: {
        preserveAspectRatio: 'xMidYMid meet',
        progressiveLoad: true,
        hideOnTransparent: true,
      },
    });
    this.#anim = anim;

    anim.addEventListener('error', (e) => this.#fail(e?.message || '动画解析失败'));

    const ready = () => {
      anim.removeEventListener('DOMLoaded', ready);
      anim.removeEventListener('loaded', ready);
      anim.setSpeed(this.#speed);
      this.#state = 'paused';
      this.#emit('ready', this.snapshot());
      this.#emit('load', this.snapshot());
      this.#emit('state', { state: this.#state });
      this.#emitFrame();
      // 预览台默认自动播放：不少动画第 0 帧是全透明的，停着看就像没加载
      if (this.#autoplay) this.play();
    };
    anim.addEventListener('DOMLoaded', ready);
    anim.addEventListener('loaded', ready);

    anim.addEventListener('complete', () => {
      if (this.#loop) return;
      this.#state = 'paused';
      this.#paintEnd();
      this.#emit('state', { state: this.#state, completed: true });
      this.#emit('complete', this.snapshot());
    });
  }

  /* ── 播放控制 ─────────────────────────────────────────────── */
  play() {
    if (!this.#anim) return;
    if (this.#anim.isPaused && this.frame >= this.totalFrames - 1) this.seekFrame(0);
    this.#anim.play();
    this.#state = 'playing';
    this.#emit('state', { state: this.#state });
    this.#startTicker();
  }

  pause() {
    if (!this.#anim) return;
    this.#anim.pause();
    this.#state = 'paused';
    this.#emit('state', { state: this.#state });
    this.#stopTicker();
    this.#emitFrame();
  }

  toggle() {
    this.isPlaying ? this.pause() : this.play();
  }

  stop() {
    if (!this.#anim) return;
    this.pause();
    this.seekFrame(0);
    this.#state = 'paused';
    this.#emit('state', { state: this.#state });
  }

  /** 跳到指定帧；播放中会延续播放 */
  seekFrame(frame) {
    if (!this.#anim) return;
    const target = clamp(Math.round(frame), 0, Math.max(0, this.totalFrames - 1));
    this.isPlaying ? this.#anim.goToAndPlay(target, true) : this.#anim.goToAndStop(target, true);
    this.#emitFrame();
  }

  /** 按比例跳转 0–1 */
  seekProgress(p) {
    this.seekFrame(clamp(p, 0, 1) * (this.totalFrames - 1));
  }

  /** 逐帧步进 */
  step(delta) {
    if (!this.#anim) return;
    this.pause();
    this.seekFrame(this.frame + delta);
  }

  setSpeed(speed) {
    this.#speed = clamp(Number(speed) || 1, 0.1, 16);
    this.#anim?.setSpeed(this.#speed);
    this.#emit('speed', { speed: this.#speed });
  }

  setLoop(loop) {
    this.#loop = Boolean(loop);
    this.#anim?.setLoop(this.#loop);
    this.#emit('loop', { loop: this.#loop });
  }

  /* ── 销毁 ─────────────────────────────────────────────────── */
  destroy() {
    this.#stopTicker();
    if (this.#anim) {
      try { this.#anim.destroy(); } catch { /* lottie 内部已清理 */ }
      this.#anim = null;
    }
    this.#el.innerHTML = '';
    this.#meta = null;
    this.#state = 'idle';
  }

  snapshot() {
    const duration = this.duration;
    return {
      ...this.#meta,
      duration,
      frame: this.frame,
      totalFrames: this.totalFrames,
      progress: duration ? this.frame / Math.max(1, this.totalFrames - 1) : 0,
      state: this.#state,
      speed: this.#speed,
      loop: this.#loop,
    };
  }

  /* ── 内部 ─────────────────────────────────────────────────── */
  #startTicker() {
    if (this.#raf) return;
    const tick = () => {
      this.#raf = 0;
      if (!this.#anim || !this.isPlaying) return;
      this.#emitFrame();
      this.#raf = requestAnimationFrame(tick);
    };
    this.#raf = requestAnimationFrame(tick);
  }

  #stopTicker() {
    if (this.#raf) cancelAnimationFrame(this.#raf);
    this.#raf = 0;
  }

  #paintEnd() {
    if (this.#anim) this.#anim.goToAndStop(this.totalFrames - 1, true);
    this.#emitFrame();
  }

  #emitFrame() {
    if (!this.#anim) return;
    const duration = this.duration;
    const frame = this.frame;
    this.#emit('frame', {
      frame,
      time: frame / this.frameRate,
      duration,
      progress: duration ? frame / Math.max(1, this.totalFrames - 1) : 0,
    });
  }

  #fail(message) {
    this.#state = 'error';
    this.#emit('error', { message });
    this.#emit('state', { state: this.#state });
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
