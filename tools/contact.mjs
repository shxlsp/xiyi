#!/usr/bin/env node
// 全资产总览图：每个资产一行，帧从左到右按动作顺序排开，方便一眼看齐全部资源。
// 用法: node tools/contact.mjs --out art-draft/preview/00_资产总览.png [--scale 0.5] [--bg "#C8B9A6"] [--gap 6]
// 行序 = 规格里的 tier 顺序 + id 字母序（与 art/manifest.json 一致），行内 = idle/move/attack/hit/death/phase。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng, hexToRgb } from './png.mjs';

function parseArgs(argv) {
  const opt = {
    out: null,
    scale: 0.5,
    bg: '#C8B9A6',
    gap: 6,
    src: 'art/src',
    exclude: 'bg,mask,water',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opt.out = argv[++i];
    else if (a === '--scale') opt.scale = +argv[++i];
    else if (a === '--bg') opt.bg = argv[++i];
    else if (a === '--gap') opt.gap = +argv[++i];
    else if (a === '--src') opt.src = argv[++i];
    else if (a === '--exclude') opt.exclude = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/contact.mjs --out <png> [--scale 0.5] [--bg "#C8B9A6"] [--gap 6] [--exclude bg,mask,water]');
      console.log('  底图 / 遮罩 / 水面贴图默认排除（用 tools/preview-scene.mjs 看合成效果）');
      process.exit(0);
    }
  }
  if (!opt.out) {
    console.error('缺少 --out');
    process.exit(2);
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const spec = JSON.parse(fs.readFileSync('art/spec/asset-spec.json', 'utf8'));
const TIER_ORDER = Object.keys(spec.tiers);
const ACTION_ORDER = ['idle', 'move', 'attack', 'hit', 'death', 'phase'];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** 双线性缩放（alpha 预乘，避免透明边发灰） */
function resize(img, scale) {
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, ((y + 0.5) / h) * img.height - 0.5);
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(img.height - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, ((x + 0.5) / w) * img.width - 0.5);
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(img.width - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);
      const acc = [0, 0, 0, 0];
      for (const [dx, dy, wgt] of [
        [x0, y0, (1 - fx) * (1 - fy)],
        [x1, y0, fx * (1 - fy)],
        [x0, y1, (1 - fx) * fy],
        [x1, y1, fx * fy],
      ]) {
        const p = (dy * img.width + dx) * 4;
        const a = img.data[p + 3] / 255;
        acc[0] += img.data[p] * a * wgt;
        acc[1] += img.data[p + 1] * a * wgt;
        acc[2] += img.data[p + 2] * a * wgt;
        acc[3] += a * wgt;
      }
      const q = (y * w + x) * 4;
      const a = acc[3];
      if (a > 1e-6) {
        out[q] = Math.round(acc[0] / a);
        out[q + 1] = Math.round(acc[1] / a);
        out[q + 2] = Math.round(acc[2] / a);
      }
      out[q + 3] = Math.round(a * 255);
    }
  }
  return { width: w, height: h, data: out };
}

const rows = [];
const excluded = new Set(opt.exclude.split(',').filter(Boolean));
for (const mf of walk(opt.src).filter((f) => f.endsWith('.manifest.json'))) {
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  if (excluded.has(m.tier)) continue;
  const dir = path.dirname(mf);
  const files = [];
  if (Array.isArray(m.frames)) m.frames.forEach((f) => files.push(f));
  else if (m.actions) {
    for (const action of Object.keys(m.actions).sort((a, b) => ACTION_ORDER.indexOf(a) - ACTION_ORDER.indexOf(b))) {
      m.actions[action].forEach((f) => files.push(f));
    }
  } else if (m.file) files.push(m.file);

  const imgs = files
    .filter((f) => fs.existsSync(path.join(dir, f)))
    .map((f) => resize(decodePng(fs.readFileSync(path.join(dir, f))), opt.scale));
  if (imgs.length) rows.push({ id: m.id, tier: m.tier, imgs });
}

rows.sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || a.id.localeCompare(b.id));

const margin = 12;
const gap = opt.gap;
const W = margin * 2 + rows.reduce((s, r) => Math.max(s, r.imgs.reduce((t, i) => t + i.width + gap, -gap)), 0);
const H = margin * 2 + rows.reduce((s, r) => s + Math.max(...r.imgs.map((i) => i.height)) + gap, -gap);

const [bgR, bgG, bgB] = hexToRgb(opt.bg);
const data = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i++) {
  data[i * 4] = bgR;
  data[i * 4 + 1] = bgG;
  data[i * 4 + 2] = bgB;
  data[i * 4 + 3] = 255;
}

let y = margin;
for (const r of rows) {
  const rowH = Math.max(...r.imgs.map((i) => i.height));
  let x = margin;
  for (const img of r.imgs) {
    const oy = y + Math.round((rowH - img.height) / 2); // 行内垂直居中
    for (let row = 0; row < img.height; row++) {
      for (let col = 0; col < img.width; col++) {
        const p = (row * img.width + col) * 4;
        const a = img.data[p + 3] / 255;
        if (a === 0) continue;
        const q = ((oy + row) * W + (x + col)) * 4;
        data[q] = Math.round(img.data[p] * a + data[q] * (1 - a));
        data[q + 1] = Math.round(img.data[p + 1] * a + data[q + 1] * (1 - a));
        data[q + 2] = Math.round(img.data[p + 2] * a + data[q + 2] * (1 - a));
      }
    }
    x += img.width + gap;
  }
  // 行分隔线
  const lineY = y + rowH + Math.floor(gap / 2);
  if (lineY < H - margin) {
    for (let col = margin; col < W - margin; col++) {
      const q = (lineY * W + col) * 4;
      data[q] = Math.round(data[q] * 0.86);
      data[q + 1] = Math.round(data[q + 1] * 0.86);
      data[q + 2] = Math.round(data[q + 2] * 0.86);
    }
  }
  y += rowH + gap;
}

fs.mkdirSync(path.dirname(opt.out), { recursive: true });
fs.writeFileSync(opt.out, encodePng({ width: W, height: H, data, alpha: false }));
console.log(`✓ ${rows.length} 行 → ${W}×${H} → ${opt.out}`);
rows.forEach((r, i) => console.log(`  ${String(i + 1).padStart(2)}. ${r.tier.padEnd(8)} ${r.id.padEnd(14)} ${r.imgs.length} 帧`));
