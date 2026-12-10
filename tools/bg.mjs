#!/usr/bin/env node
// 战场底图规格化：把 AI 生成的底图 → 750×800（cover 裁切）+ 去掉 alpha（RGB）+ 写清单。
// 用法: node tools/bg.mjs --in <draft.png> --id qiantan --layer 浅滩 [--out art/src/bg] [--size 750x800]
// 底图必须完全干燥：低洼水域由遮罩 + 水面贴图在运行时叠加，底图里不能烘焙水面。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng, encodePngPalette } from './png.mjs';
import { quantize } from './lib/quantize.mjs';

function parseArgs(argv) {
  const opt = { in: null, id: null, layer: null, out: 'art/src/bg', size: '750x800', note: null, colors: 256 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in') opt.in = argv[++i];
    else if (a === '--id') opt.id = argv[++i];
    else if (a === '--layer') opt.layer = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--size') opt.size = argv[++i];
    else if (a === '--note') opt.note = argv[++i];
    else if (a === '--colors') opt.colors = +argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/bg.mjs --in <draft.png> --id qiantan --layer 浅滩 [--out art/src/bg] [--size 750x800] [--colors 256]');
      console.log('  --colors 0 表示不量化（真彩 RGB）；默认 256 色索引 PNG，体积约为真彩的 1/3');
      process.exit(0);
    }
  }
  if (!opt.in || !opt.id) {
    console.error('缺少 --in / --id');
    process.exit(2);
  }
  const [w, h] = opt.size.split('x').map(Number);
  if (!w || !h) {
    console.error('--size 格式应为 宽x高');
    process.exit(2);
  }
  opt.w = w;
  opt.h = h;
  return opt;
}

/** 双线性缩放到目标尺寸（不裁切） */
function resize(img, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.max(0, ((y + 0.5) / h) * img.height - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.max(0, ((x + 0.5) / w) * img.width - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const fx = sx - x0;
      const q = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = img.data[(y0 * img.width + x0) * 4 + c];
        const b = img.data[(y0 * img.width + x1) * 4 + c];
        const d = img.data[(y1 * img.width + x0) * 4 + c];
        const e = img.data[(y1 * img.width + x1) * 4 + c];
        out[q + c] = Math.round(a + (b - a) * fx + (d - a) * fy + (a - b - d + e) * fx * fy);
      }
      out[q + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

const opt = parseArgs(process.argv.slice(2));
const src = decodePng(fs.readFileSync(opt.in));

// cover：放大到能铺满目标尺寸，再居中裁切
const scale = Math.max(opt.w / src.width, opt.h / src.height);
const sw = Math.max(opt.w, Math.round(src.width * scale));
const sh = Math.max(opt.h, Math.round(src.height * scale));
const scaled = resize(src, sw, sh);
const ox = Math.round((sw - opt.w) / 2);
const oy = Math.round((sh - opt.h) / 2);
const data = new Uint8Array(opt.w * opt.h * 4);
for (let y = 0; y < opt.h; y++) {
  const from = ((y + oy) * sw + ox) * 4;
  data.set(scaled.data.subarray(from, from + opt.w * 4), y * opt.w * 4);
}

const dir = path.join(opt.out, opt.id);
fs.mkdirSync(dir, { recursive: true });
const file = `bg_${opt.id}.png`;
let png;
let colorNote = '真彩 RGB';
if (opt.colors > 0) {
  const { palette, indices } = quantize(data, opt.w, opt.h, opt.colors);
  png = encodePngPalette({ width: opt.w, height: opt.h, indices, palette });
  colorNote = `索引色 ${palette.length} 色`;
} else {
  png = encodePng({ width: opt.w, height: opt.h, data, alpha: false });
}
fs.writeFileSync(path.join(dir, file), png);

const manifest = {
  id: opt.id,
  tier: 'bg',
  layer: opt.layer || opt.id,
  size: [opt.w, opt.h],
  anchor: [0.5, 0.5],
  source: {
    method: 'ai+manual',
    model: 'seedream',
    draft: opt.in,
    date: new Date().toISOString().slice(0, 10),
    note: `AI 生成后由 tools/bg.mjs 规格化（${src.width}×${src.height} → ${opt.w}×${opt.h}，cover 裁切，去 alpha，${colorNote}）`,
  },
  file,
  note: opt.note || '底图为退潮状态的干燥地面；低洼水域由遮罩 + 水面贴图在运行时叠加。',
};
fs.writeFileSync(path.join(dir, `${opt.id}.manifest.json`), JSON.stringify(manifest, null, 2) + '\n');

const kb = (fs.statSync(path.join(dir, file)).size / 1024).toFixed(0);
console.log(`✓ ${opt.id.padEnd(13)} ${src.width}×${src.height} → ${opt.w}×${opt.h}  ${kb}KB  ${opt.layer || ''}`);
