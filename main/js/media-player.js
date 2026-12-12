/**
 * media-player.js
 * 预览台的唯一入口：按 kind 交给 Lottie 或图片引擎，对外只暴露一套接口与事件。
 * 上层（controls / main）从此不必关心「这一格到底是动画还是图片」。
 *
 * 事件与 LottiePlayer 相同：ready / load / frame / state / complete / speed / loop / error
 */

import { LottiePlayer } from './lottie-player.js';
import { ImagePlayer } from './image-player.js';

const EVENTS = ['ready', 'load', 'frame', 'state', 'complete', 'speed', 'loop', 'error'];

export class MediaPlayer extends EventTarget {
  #lottie;
  #image;
  #current;

  constructor(container) {
    super();
    this.#lottie = new LottiePlayer(container);
    this.#image = new ImagePlayer(container);
    this.#current = this.#lottie;

    for (const type of EVENTS) {
      for (const engine of [this.#lottie, this.#image]) {
        engine.addEventListener(type, (e) =>
          this.dispatchEvent(new CustomEvent(type, { detail: e.detail }))
        );
      }
    }
  }

  get kind() { return this.#current === this.#image ? 'image' : 'lottie'; }
  get meta() { return this.#current.meta; }
  get state() { return this.#current.state; }
  get isPlaying() { return this.#current.isPlaying; }
  get loop() { return this.#current.loop; }
  get speed() { return this.#current.speed; }
  get frame() { return this.#current.frame; }
  get totalFrames() { return this.#current.totalFrames; }
  get frameRate() { return this.#current.frameRate; }
  get duration() { return this.#current.duration; }

  /** @param {{kind?: 'lottie'|'image'}} media */
  load(media) {
    const next = media.kind === 'image' ? this.#image : this.#lottie;
    const other = next === this.#image ? this.#lottie : this.#image;
    other.destroy(); // 换引擎前把上一个彻底停掉，别让它在后台转
    this.#current = next;
    next.load(media);
  }

  play() { this.#current.play(); }
  pause() { this.#current.pause(); }
  toggle() { this.#current.toggle(); }
  stop() { this.#current.stop(); }
  seekFrame(frame) { this.#current.seekFrame(frame); }
  seekProgress(p) { this.#current.seekProgress(p); }
  step(delta) { this.#current.step(delta); }
  setSpeed(speed) { this.#current.setSpeed(speed); }
  setLoop(loop) { this.#current.setLoop(loop); }

  destroy() {
    this.#lottie.destroy();
    this.#image.destroy();
  }

  snapshot() { return this.#current.snapshot(); }
}
