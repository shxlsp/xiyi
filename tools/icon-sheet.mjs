#!/usr/bin/env node
// 图标 / 单帧资产网格总览：把 art/src 下指定 tier + id 前缀的资产拼成网格，透明区域画棋盘格，方便一眼验收。
// 用法: node tools/icon-sheet.mjs --out <png> [--tier icon] [--prefix ach_,equip_] [--cols 10] [--cell 96] [--gap 6] [--src art/src]
//   --prefix  逗号分隔的 id 前缀；留空 = 该 tier 全部
//   --cell    每格边长（像素）；资产按比例缩放后居中放入
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';

function parseArgs(argv) {
  const opt = { out: null, tier: 'icon', prefix: '', cols: 10, cell: 96, gap: 6, src: 'art/src' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--out') opt.out = next();
    else if (a === '--tier') opt.tier = next();
    else if (a === '--prefix') opt.prefix = next();
    else if (a === '--cols') opt.cols = +next();
    else if (a === '--cell') opt.cell = +next();
    else if (a === '--gap') opt.gap = +next();
    else if (a === '--src') opt.src = next();
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/icon-sheet.mjs --out <png> [--tier icon] [--prefix ach_,equip_] [--cols 10] [--cell 96] [--gap 6]');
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
const tierDir = path.join(opt.src, opt.tier);
if (!fs.existsSync(tierDir)) {
  console.error(`没有这个 tier 目录：${tierDir}`);
  process.exit(2);
}
const prefixes = opt.prefix ? opt.prefix.split(',').map((s) => s.trim()).filter(Boolean) : [''];

const ids = fs
  .readdirSync(tierDir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && prefixes.some((p) => e.name.startsWith(p)))
  .map((e) => e.name)
  .sort();

const items = [];
for (const id of ids) {
  const dir = path.join(tierDir, id);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
  for (const f of files) items.push({ id, file: path.join(dir, f) });
}
if (!items.length) {
  console.error('没有匹配的资产');
  process.exit(2);
}

const cols = Math.min(opt.cols, items.length);
const rows = Math.ceil(items.length / cols);
const cell = opt.cell;
const gap = opt.gap;
const W = cols * cell + (cols + 1) * gap;
const H = rows * cell + (rows + 1) * gap;
const out = new Uint8Array(W * H * 4);

// 棋盘格底（浅 / 深灰），让透明区域与浅色主体都能分辨
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const c = ((x >> 3) + (y >> 3)) % 2 === 0 ? 0x4a : 0x5a;
    const o = (y * W + x) * 4;
    out[o] = c;
    out[o + 1] = c;
    out[o + 2] = c + 6;
    out[o + 3] = 255;
  }
}

function blit(img, dx, dy, dw, dh) {
  const ch = img.data.length / (img.width * img.height);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(img.height - 1, Math.floor(((y + 0.5) / dh) * img.height));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(img.width - 1, Math.floor(((x + 0.5) / dw) * img.width));
      const s = (sy * img.width + sx) * ch;
      const a = ch === 4 ? img.data[s + 3] : 255;
      if (a === 0) continue;
      const d = ((dy + y) * W + dx + x) * 4;
      const af = a / 255;
      out[d] = Math.round(img.data[s] * af + out[d] * (1 - af));
      out[d + 1] = Math.round(img.data[s + 1] * af + out[d + 1] * (1 - af));
      out[d + 2] = Math.round(img.data[s + 2] * af + out[d + 2] * (1 - af));
    }
  }
}

items.forEach((it, i) => {
  const img = decodePng(fs.readFileSync(it.file));
  const k = Math.min(cell / img.width, cell / img.height);
  const dw = Math.max(1, Math.round(img.width * k));
  const dh = Math.max(1, Math.round(img.height * k));
  const col = i % cols;
  const row = Math.floor(i / cols);
  const ox = gap + col * (cell + gap) + Math.round((cell - dw) / 2);
  const oy = gap + row * (cell + gap) + Math.round((cell - dh) / 2);
  blit(img, ox, oy, dw, dh);
});

fs.mkdirSync(path.dirname(opt.out), { recursive: true });
fs.writeFileSync(opt.out, encodePng({ width: W, height: H, data: out }));
console.log(`${items.length} 个资产 → ${opt.out}（${cols}×${rows}，${W}×${H}）`);
for (let r = 0; r < rows; r++) {
  console.log(`  第 ${r + 1} 行: ` + items.slice(r * cols, (r + 1) * cols).map((x) => x.id).join(' | '));
}
