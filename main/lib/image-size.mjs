/**
 * image-size.mjs
 * 只看文件头拿图片尺寸，零依赖：PNG 的 IHDR、JPEG 的 SOF、GIF 的屏幕描述符、
 * WebP 的 VP8 / VP8L / VP8X 头，以及 SVG 的 width/height 或 viewBox。
 * 拿不准就返回 { w: 0, h: 0 }，上层按正方形兜底。
 */

const IMAGE_EXT = new Set(['svg', 'png', 'jpg', 'jpeg', 'gif', 'webp']);

const extOf = (name) => String(name).toLowerCase().replace(/^.*\./, '');
const isImage = (name) => IMAGE_EXT.has(extOf(name));

function pngSize(buf) {
  // 89 50 4E 47 · IHDR 紧跟其后，宽高各 4 字节大端
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    // 这几个段没有长度字段，直接跳过
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    // SOF0/1/2/…：宽高就在这里（C4 DHT / C8 JPG / CC DAC 不是）
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** GIF：逻辑屏幕描述符里就是画布宽高，小端 */
function gifSize(buf) {
  if (buf.length < 10 || buf.toString('latin1', 0, 6).slice(0, 3) !== 'GIF') return null;
  return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
}

/** WebP 是 RIFF 容器：fourcc 在 12、块长度在 16，数据从 20 开始，三种编码各不相同 */
function webpSize(buf) {
  if (buf.length < 30) return null;
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;

  switch (buf.toString('latin1', 12, 16)) {
    case 'VP8X': // 扩展格式：flags + 3 字节保留，然后 canvas 宽高各 3 字节（存的是减 1）
      return { w: buf.readUIntLE(24, 3) + 1, h: buf.readUIntLE(27, 3) + 1 };
    case 'VP8L': { // 无损：0x2F 签名 + 14 位宽 + 14 位高打包在 4 字节里
      const bits = buf.readUInt32LE(21);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    case 'VP8 ': // 有损：3 字节帧标签，跳过 9D 01 2A 起始码后就是宽高
      return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    default:
      return null;
  }
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? m[2] ?? m[3] ?? '' : '';
};

/** 512 / 512px / 512.0 认，100% / 100vw 不认（返回 0，让 viewBox 接管） */
const px = (value) => {
  const m = String(value).match(/^\s*(-?[\d.]+)\s*(px)?\s*$/i);
  return m ? Math.round(parseFloat(m[1])) : 0;
};

function svgSize(buf) {
  const tag = buf.toString('utf8').match(/<svg\b[^>]*>/i)?.[0] ?? '';
  const w = px(attr(tag, 'width'));
  const h = px(attr(tag, 'height'));
  if (w > 0 && h > 0) return { w, h };

  const box = attr(tag, 'viewBox').trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box[2] > 0 && box[3] > 0) return { w: Math.round(box[2]), h: Math.round(box[3]) };
  return null;
}

const PARSERS = {
  png: pngSize,
  jpg: jpegSize,
  jpeg: jpegSize,
  gif: gifSize,
  webp: webpSize,
  svg: svgSize,
};

/**
 * @param {Buffer} buf
 * @param {string} ext 不带点的小写后缀
 * @returns {{w:number,h:number}}
 */
export function imageSize(buf, ext) {
  const size = PARSERS[ext]?.(buf) ?? null;
  return size && size.w > 0 && size.h > 0 ? size : { w: 0, h: 0 };
}

export { extOf, isImage, IMAGE_EXT };
