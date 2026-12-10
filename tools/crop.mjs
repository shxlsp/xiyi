#!/usr/bin/env node
// 草稿图局部裁切：把精灵图的某一块（或某几格）单独存出来，方便排查「物件跨格 / 标签混入 / 抠图异常」。
// 用法: node tools/crop.mjs --in <png> --out <png> --region x,y,w,h [--scale 1] [--grid 5x2] [--cells 0,1,2]
//   --grid  配合 --cells：按网格把指定格子拼成一张图（每格原样，不裁边）
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';

function parseArgs(argv) {
  const opt = { scale: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--in') opt.in = next();
    else if (a === '--out') opt.out = next();
    else if (a === '--region') opt.region = next().split(',').map(Number);
    else if (a === '--scale') opt.scale = +next();
    else if (a === '--grid') opt.grid = next();
    else if (a === '--cells') opt.cells = next().split(',').map(Number);
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/crop.mjs --in <png> --out <png> --region x,y,w,h [--scale 1]');
      console.log('      node tools/crop.mjs --in <png> --out <png> --grid 5x2 --cells 0,1,2 [--scale 1]');
      process.exit(0);
    }
  }
  if (!opt.in || !opt.out) {
    console.error('缺少 --in 或 --out');
    process.exit(2);
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const img = decodePng(fs.readFileSync(opt.in));
const ch = img.data.length / (img.width * img.height);

function copyRegion(src, x0, y0, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(src.height - 1, Math.max(0, y0 + y));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(src.width - 1, Math.max(0, x0 + x));
      const s = (sy * src.width + sx) * ch;
      const d = (y * w + x) * 4;
      out[d] = src.data[s];
      out[d + 1] = src.data[s + 1];
      out[d + 2] = src.data[s + 2];
      out[d + 3] = ch === 4 ? src.data[s + 3] : 255;
    }
  }
  return { width: w, height: h, data: out };
}

function scaleImg(src, k) {
  if (k === 1) return src;
  const w = Math.max(1, Math.round(src.width * k));
  const h = Math.max(1, Math.round(src.height * k));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) / h) * src.height));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(src.width - 1, Math.floor(((x + 0.5) / w) * src.width));
      const s = (sy * src.width + sx) * 4;
      const d = (y * w + x) * 4;
      out[d] = src.data[s];
      out[d + 1] = src.data[s + 1];
      out[d + 2] = src.data[s + 2];
      out[d + 3] = src.data[s + 3];
    }
  }
  return { width: w, height: h, data: out };
}

let result;
if (opt.grid) {
  const [cols, rows] = opt.grid.split('x').map(Number);
  const cw = Math.floor(img.width / cols);
  const chh = Math.floor(img.height / rows);
  const cells = opt.cells ?? Array.from({ length: cols * rows }, (_, i) => i);
  const gap = 8;
  const W = cells.length * cw + (cells.length + 1) * gap;
  const H = chh + gap * 2;
  const out = new Uint8Array(W * H * 4).fill(40);
  for (let i = 0; i < W * H; i++) out[i * 4 + 3] = 255;
  cells.forEach((c, i) => {
    const cx = (c % cols) * cw;
    const cy = Math.floor(c / cols) * chh;
    const part = copyRegion(img, cx, cy, cw, chh);
    const ox = gap + i * (cw + gap);
    for (let y = 0; y < chh; y++) {
      for (let x = 0; x < cw; x++) {
        const s = (y * cw + x) * 4;
        const d = ((y + gap) * W + ox + x) * 4;
        out[d] = part.data[s];
        out[d + 1] = part.data[s + 1];
        out[d + 2] = part.data[s + 2];
        out[d + 3] = 255;
      }
    }
  });
  result = { width: W, height: H, data: out };
} else if (opt.region) {
  const [x, y, w, h] = opt.region;
  result = copyRegion(img, x, y, w, h);
} else {
  console.error('需要 --region 或 --grid');
  process.exit(2);
}

result = scaleImg(result, opt.scale);
fs.mkdirSync(path.dirname(opt.out), { recursive: true });
fs.writeFileSync(opt.out, encodePng({ width: result.width, height: result.height, data: result.data }));
console.log(`${opt.in} → ${opt.out}（${result.width}×${result.height}）`);
