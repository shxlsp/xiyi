// 零依赖 PNG 读写（仅支持 8bit、非隔行、灰度/RGB/灰度+Alpha/RGBA）
// 目的：美术管线（抠图 / 校验）不引入任何第三方依赖，Cocos 工程与 CI 都能直接跑。
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * 解码 PNG，统一输出 RGBA（Uint8Array，长度 = width*height*4）
 * @returns {{width:number,height:number,data:Uint8Array,colorType:number,hasAlpha:boolean}}
 */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是 PNG 文件');

  let offset = 8;
  let ihdr = null;
  const idat = [];
  let palette = null;
  let trns = null;

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!ihdr) throw new Error('缺少 IHDR');

  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const interlace = ihdr[12];

  if (bitDepth !== 8) throw new Error(`仅支持 8bit，当前 bitDepth=${bitDepth}`);
  if (interlace !== 0) throw new Error('不支持隔行 PNG');
  if (colorType === 3) {
    if (!palette) throw new Error('索引色 PNG 缺少 PLTE');
  } else if (![0, 2, 4, 6].includes(colorType)) {
    throw new Error(`不支持的 colorType=${colorType}`);
  }

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  const bpp = channels;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('IDAT 数据长度不足');

  const lines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const rawByte = raw[src + x];
      const a = x >= bpp ? lines[dst + x - bpp] : 0;
      const b = y > 0 ? lines[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? lines[dst - stride + x - bpp] : 0;
      let value = rawByte;
      if (filter === 1) value = rawByte + a;
      else if (filter === 2) value = rawByte + b;
      else if (filter === 3) value = rawByte + ((a + b) >> 1);
      else if (filter === 4) value = rawByte + paeth(a, b, c);
      else if (filter !== 0) throw new Error(`未知的行过滤器 ${filter}`);
      lines[dst + x] = value & 0xff;
    }
  }

  const out = new Uint8Array(width * height * 4);
  const hasAlpha = colorType === 4 || colorType === 6 || (colorType === 3 && !!trns);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const s = i * bpp;
    if (colorType === 0) {
      out[p] = out[p + 1] = out[p + 2] = lines[s];
      out[p + 3] = 255;
    } else if (colorType === 2) {
      out[p] = lines[s];
      out[p + 1] = lines[s + 1];
      out[p + 2] = lines[s + 2];
      out[p + 3] = 255;
    } else if (colorType === 4) {
      out[p] = out[p + 1] = out[p + 2] = lines[s];
      out[p + 3] = lines[s + 1];
    } else if (colorType === 6) {
      out[p] = lines[s];
      out[p + 1] = lines[s + 1];
      out[p + 2] = lines[s + 2];
      out[p + 3] = lines[s + 3];
    } else {
      const idx = lines[s];
      out[p] = palette[idx * 3];
      out[p + 1] = palette[idx * 3 + 1];
      out[p + 2] = palette[idx * 3 + 2];
      out[p + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }

  return { width, height, data: out, colorType, hasAlpha };
}

/** 只读 IHDR，用于快速取尺寸（不解码像素） */
export function readPngHeader(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是 PNG 文件');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  return { width, height, bitDepth, colorType, hasAlpha: colorType === 4 || colorType === 6 };
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** 编码 PNG。默认 RGBA；传 alpha:false 输出不带 alpha 通道的 RGB（底图 / 水面贴图用，省体积且符合契约 R3）。 */
export function encodePng({ width, height, data, alpha = true }) {
  const channels = alpha ? 4 : 3;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  const src = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    const rowStart = y * (stride + 1) + 1;
    if (alpha) {
      src.copy(raw, rowStart, y * width * 4, (y + 1) * width * 4);
    } else {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4;
        const q = rowStart + x * 3;
        raw[q] = src[p];
        raw[q + 1] = src[p + 1];
        raw[q + 2] = src[p + 2];
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = alpha ? 6 : 2; // 6=RGBA, 2=RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 编码索引色 PNG（colorType 3，无 tRNS → 不带 alpha）。palette 为 [[r,g,b], ...]，indices 为每像素下标。 */
export function encodePngPalette({ width, height, indices, palette }) {
  if (palette.length === 0 || palette.length > 256) throw new Error(`色板数量必须在 1–256，当前 ${palette.length}`);
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: None
    for (let x = 0; x < width; x++) raw[y * (width + 1) + 1 + x] = indices[y * width + x];
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 3; // 索引色
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const plte = Buffer.alloc(palette.length * 3);
  palette.forEach((c, i) => {
    plte[i * 3] = c[0];
    plte[i * 3 + 1] = c[1];
    plte[i * 3 + 2] = c[2];
  });
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}
