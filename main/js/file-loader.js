/**
 * file-loader.js
 * 一切「拿到动画 JSON」的入口：拖拽、文件选择、URL 拉取。
 * 输出统一为 { animationData, name, bytes, source }，不关心怎么渲染。
 *
 * 事件：load / error / dragging
 */

const isLottieFile = (name) => /\.(json|lottie)$/i.test(name);
const GZIP_MAGIC = [0x1f, 0x8b];

export class FileLoader extends EventTarget {
  #input;
  #dragDepth = 0;

  constructor({ input, accept } = {}) {
    super();
    this.#input = input;
    if (accept) input?.setAttribute('accept', accept);

    input?.addEventListener('change', () => {
      const files = [...(input.files || [])];
      input.value = '';
      if (files.length) this.loadFiles(files);
    });

    this.#bindDrop();
  }

  /* ── 拖拽 ─────────────────────────────────────────────────── */
  #bindDrop() {
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');

    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (++this.#dragDepth === 1) this.#setDragging(true);
    });

    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });

    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      // 离开窗口才真正退出（用坐标兜底，避免 iframe / 子元素抖动）
      if (--this.#dragDepth <= 0 || e.clientX <= 0 || e.clientY <= 0) {
        this.#dragDepth = 0;
        this.#setDragging(false);
      }
    });

    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.#dragDepth = 0;
      this.#setDragging(false);
      const files = [...(e.dataTransfer?.files || [])].filter((f) => f.size > 0);
      if (files.length) this.loadFiles(files);
    });
  }

  #setDragging(on) {
    document.body.classList.toggle('is-dragging', on);
    this.dispatchEvent(new CustomEvent('dragging', { detail: { dragging: on } }));
  }

  /* ── 读取 ─────────────────────────────────────────────────── */
  /** @param {File[]} files */
  async loadFiles(files) {
    const candidates = files.filter((f) => isLottieFile(f.name) || /\.tgs$/i.test(f.name));

    if (!candidates.length) {
      this.#error('只认识 .json / .lottie 文件');
      return;
    }
    if (candidates.length > 1) {
      this.dispatchEvent(
        new CustomEvent('info', { detail: { message: `一次只能预览一个，已载入「${candidates[0].name}」` } })
      );
    }

    const file = candidates[0];
    try {
      const bytes = await file.slice(0, 2).arrayBuffer();
      if (new Uint8Array(bytes)[0] === GZIP_MAGIC[0] && new Uint8Array(bytes)[1] === GZIP_MAGIC[1]) {
        this.#error('这是 gzip 压缩的 .tgs，请先解压成 .json');
        return;
      }

      const text = await file.text();
      const animationData = this.#parse(text, file.name);
      this.dispatchEvent(
        new CustomEvent('load', {
          detail: {
            animationData,
            name: file.name.replace(/\.(json|lottie)$/i, ''),
            bytes: file.size,
            source: '本地文件',
          },
        })
      );
    } catch (err) {
      this.#error(err.message || '文件读取失败');
    }
  }

  /** 从 URL 载入（资源库点击走这里）；label 只用于界面展示 */
  async loadUrl(url, name = '', label = '') {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`请求失败 ${res.status}`);
      const text = await res.text();
      const animationData = this.#parse(text, name || url);
      const bytes = new Blob([text]).size;
      this.dispatchEvent(
        new CustomEvent('load', {
          detail: { animationData, name: name || url.split('/').pop(), bytes, source: label || url },
        })
      );
    } catch (err) {
      this.#error(err.message || '无法读取该动画');
    }
  }

  #parse(text, name = '') {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('JSON 解析失败，文件可能已损坏');
    }
    if (!data || !Array.isArray(data.layers) || typeof data.fr !== 'number') {
      throw new Error('这不是 Lottie 动画（缺少 layers / fr 字段）');
    }
    if (!data.w || !data.h) throw new Error('动画缺少画布尺寸 w / h');
    return data;
  }

  #error(message) {
    this.dispatchEvent(new CustomEvent('error', { detail: { message } }));
  }
}
