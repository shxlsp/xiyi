#!/usr/bin/env node
// 资产预览：把一个 manifest 的所有帧拼成网格图，放大并贴在指定底色上，用于评审与回归对比。
// 用法: node tools/preview.mjs --manifest <path> --out <png> [--scale 3] [--bg "#0E2A47"] [--cols 4] [--gap 8]
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng, hexToRgb } from './png.mjs';

function parseArgs(argv) {
  const opt = { scale: 3, bg: '#0E2A47', cols: 4, gap: 8 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--manifest') opt.manifest = next();
    else if (a === '--out') opt.out = next();
    else if (a === '--scale') opt.scale = +next();
    else if (a === '--bg') opt.bg = next();
    else if (a === '--cols') opt.cols = +next();
    else if (a === '--gap') opt.gap = +next();
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/preview.mjs --manifest <path> --out <png> [--scale 3] [--bg "#0E2A47"] [--cols 4] [--gap 8]');
      process.exit(0);
    }
  }
  if (!opt.manifest || !opt.out) {
    console.error('缺少 --manifest 或 --out');
    process.exit(2);
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const manifestPath = path.resolve(opt.manifest);
const dir = path.dirname(manifestPath);
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const frames = [];
if (manifest.actions) {
  for (const [action, files] of Object.entries(manifest.actions)) {
    for (const f of files) frames.push({ label: `${action}/${f.match(/_(\d+)\.png$/)?.[1] ?? ''}`, file: f });
  }
} else if (Array.isArray(manifest.frames)) {
  for (const f of manifest.frames) frames.push({ label: f.match(/_(\d+)\.png$/)?.[1] ?? '', file: f });
} else if (manifest.file) {
  frames.push({ label: '', file: manifest.file });
}

if (frames.length === 0) {
  console.error('manifest 中没有帧');
  process.exit(2);
}

const images = frames.map((f) => ({ ...f, img: decodePng(fs.readFileSync(path.join(dir, f.file))) }));
const cellW = Math.max(...images.map((i) => i.img.width)) * opt.scale;
const cellH = Math.max(...images.map((i) => i.img.height)) * opt.scale;
const cols = Math.min(opt.cols, images.length);
const rows = Math.ceil(images.length / cols);
const W = cols * cellW + (cols + 1) * opt.gap;
const H = rows * cellH + (rows + 1) * opt.gap;
const [br, bg_, bb] = hexToRgb(opt.bg);
const out = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i++) {
  out[i * 4] = br;
  out[i * 4 + 1] = bg_;
  out[i * 4 + 2] = bb;
  out[i * 4 + 3] = 255;
}

images.forEach((item, idx) => {
  const { img } = item;
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  // 每格内水平居中、底边贴齐（与精灵锚点一致）
  const originX = opt.gap + col * (cellW + opt.gap) + Math.round((cellW - img.width * opt.scale) / 2);
  const originY = opt.gap + row * (cellH + opt.gap) + (cellH - img.height * opt.scale);
  for (let y = 0; y < img.height * opt.scale; y++) {
    for (let x = 0; x < img.width * opt.scale; x++) {
      const sx = Math.floor(x / opt.scale);
      const sy = Math.floor(y / opt.scale);
      const sp = (sy * img.width + sx) * 4;
      const a = img.data[sp + 3] / 255;
      if (a === 0) continue;
      const dx = originX + x;
      const dy = originY + y;
      if (dx < 0 || dy < 0 || dx >= W || dy >= H) continue;
      const dp = (dy * W + dx) * 4;
      out[dp] = Math.round(img.data[sp] * a + out[dp] * (1 - a));
      out[dp + 1] = Math.round(img.data[sp + 1] * a + out[dp + 1] * (1 - a));
      out[dp + 2] = Math.round(img.data[sp + 2] * a + out[dp + 2] * (1 - a));
    }
  }
});

fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
fs.writeFileSync(opt.out, encodePng({ width: W, height: H, data: out }));
console.log(`预览: ${opt.out}  ${W}×${H}  ${images.length} 帧  ×${opt.scale}  底色 ${opt.bg}`);
console.log('帧序: ' + images.map((i, n) => `${n}:${i.label}`).join('  '));
