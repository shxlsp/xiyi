#!/usr/bin/env node
// 规格化缩放：把任意尺寸的源图缩到契约尺寸，并按锚点对齐、留透明边。
// 用法: node tools/resize.mjs --in <png> --out <png> --size 96x96 [--fit contain|cover] [--align bottom|center] [--pad 1]
// 核心算法在 tools/lib/sprite.mjs（与 slice.mjs 共用）。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng, alphaBBox, scaleAlign } from './lib/sprite.mjs';

function parseArgs(argv) {
  const opt = { fit: 'contain', align: 'bottom', pad: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in') opt.in = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--size') opt.size = argv[++i];
    else if (a === '--fit') opt.fit = argv[++i];
    else if (a === '--align') opt.align = argv[++i];
    else if (a === '--pad') opt.pad = +argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/resize.mjs --in <in.png> --out <out.png> --size 96x96 [--fit contain|cover] [--align bottom|center] [--pad 1]');
      process.exit(0);
    }
  }
  if (!opt.in || !opt.out || !opt.size) {
    console.error('缺少 --in / --out / --size');
    process.exit(2);
  }
  const [w, h] = opt.size.split('x').map(Number);
  if (!w || !h) {
    console.error('--size 格式应为 宽x高，例如 96x96');
    process.exit(2);
  }
  opt.w = w;
  opt.h = h;
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const img = decodePng(fs.readFileSync(opt.in));
const bbox = alphaBBox(img);
if (!bbox) {
  console.error('源图全透明，无法缩放');
  process.exit(2);
}

const result = scaleAlign(img, bbox, { w: opt.w, h: opt.h, fit: opt.fit, align: opt.align, pad: opt.pad });
fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
fs.writeFileSync(opt.out, encodePng(result));

const sw = bbox.maxX - bbox.minX + 1;
const sh = bbox.maxY - bbox.minY + 1;
console.log(
  `源主体 ${sw}×${sh} → 缩放 ${result.scaled[0]}×${result.scaled[1]}（${result.scale.toFixed(4)}×，${result.downscale ? '面积平均' : '双线性'}）→ 画布 ${opt.w}×${opt.h}，偏移 (${result.offset[0]},${result.offset[1]})，对齐 ${opt.align}`,
);
console.log(`输出: ${opt.out}`);
