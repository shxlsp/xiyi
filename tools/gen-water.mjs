#!/usr/bin/env node
// 生成可平铺水面贴图：512×512、RGB（无 alpha）、四方连续，浅水 / 深水 / 黑水各一张。
// 用法: node tools/gen-water.mjs [--out art/src/water] [--size 512] [--seed 20261209]
// AI 生图很难保证四方无缝，所以水面贴图用周期噪声脚本生成；透明度交给引擎材质。
import fs from 'node:fs';
import path from 'node:path';
import { encodePng, hexToRgb } from './png.mjs';

/** 三种水面：颜色全部取自 6 色色板 */
const WATERS = [
  { id: 'qianshui', name: '浅水', base: '#2E8B9A', light: '#E8F1F2', dark: '#0E2A47', band: 0.5, glint: 0.86 },
  { id: 'shenshui', name: '深水', base: '#0E2A47', light: '#2E8B9A', dark: '#1A1423', band: 0.55, glint: 0.9 },
  { id: 'heishui', name: '黑水', base: '#1A1423', light: '#0E2A47', dark: '#0E2A47', band: 0.6, glint: 0.93 },
];

function parseArgs(argv) {
  const opt = { out: 'art/src/water', size: 512, seed: 20261209 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opt.out = argv[++i];
    else if (a === '--size') opt.size = +argv[++i];
    else if (a === '--seed') opt.seed = +argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/gen-water.mjs [--out art/src/water] [--size 512] [--seed 20261209]');
      process.exit(0);
    }
  }
  return opt;
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = t;
    r = Math.imul(r ^ (r >>> 15), r | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** 周期值噪声：晶格坐标取模，保证四方连续 */
function makeNoise(rand, cells) {
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  const smooth = (t) => t * t * (3 - 2 * t);
  return (u, v) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = smooth(x - x0);
    const fy = smooth(y - y0);
    const xa = ((x0 % cells) + cells) % cells;
    const xb = (xa + 1) % cells;
    const ya = ((y0 % cells) + cells) % cells;
    const yb = (ya + 1) % cells;
    const a = grid[ya * cells + xa];
    const b = grid[ya * cells + xb];
    const c = grid[yb * cells + xa];
    const d = grid[yb * cells + xb];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const opt = parseArgs(process.argv.slice(2));
const S = opt.size;
let failed = false;

for (const [index, water] of WATERS.entries()) {
  const rand = mulberry32(opt.seed + index * 7919);
  const n1 = makeNoise(rand, 4);
  const n2 = makeNoise(rand, 8);
  const n3 = makeNoise(rand, 16);
  const n4 = makeNoise(rand, 32);
  const w1 = makeNoise(rand, 6);
  const w2 = makeNoise(rand, 12);

  const base = hexToRgb(water.base);
  const light = hexToRgb(water.light);
  const dark = hexToRgb(water.dark);

  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      const fbm = n1(u, v) * 0.5 + n2(u, v) * 0.28 + n3(u, v) * 0.15 + n4(u, v) * 0.07;
      // 波纹：脊状噪声，接近 1 的地方是亮线
      const wave = 1 - Math.abs(2 * (w1(u, v) * 0.65 + w2(u, v) * 0.35) - 1);

      // 水彩分层：把连续噪声压成几档，档间留一点过渡
      const levels = 4;
      const scaled = fbm * levels;
      const fl = Math.floor(scaled);
      const fr = scaled - fl;
      const soft = Math.max(0, Math.min(1, (fr - 0.35) / 0.3));
      const t = Math.min(1, (fl + soft) / levels);

      let color = mix(dark, base, Math.min(1, t * 2));
      if (t > 0.5) color = mix(base, light, (t - 0.5) * 2 * water.band);

      // 波纹亮线
      const line = Math.max(0, (wave - water.glint) / (1 - water.glint));
      if (line > 0) color = mix(color, light, Math.min(1, line * 1.6) * 0.85);

      // 档位交界处压一圈暗边，贴近「清晰描边」的手绘感
      if (fr > 0.32 && fr < 0.38) color = mix(color, dark, 0.35);

      const p = (y * S + x) * 4;
      data[p] = Math.round(color[0]);
      data[p + 1] = Math.round(color[1]);
      data[p + 2] = Math.round(color[2]);
      data[p + 3] = 255;
    }
  }

  // 无缝自检：接缝两侧的相邻像素差，必须落在图内相邻像素差的分布之内（不超过 p95）。
  // 注意不能拿「图内均值」当基准——水彩分层会在图内制造大量硬边，均值远高于平滑处，会误判。
  const colDiff = (x1, x2) => {
    let s = 0;
    for (let y = 0; y < S; y++) {
      const p = (y * S + x1) * 4;
      const q = (y * S + x2) * 4;
      s += Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) + Math.abs(data[p + 2] - data[q + 2]);
    }
    return s / (S * 3);
  };
  const rowDiff = (y1, y2) => {
    let s = 0;
    for (let x = 0; x < S; x++) {
      const p = (y1 * S + x) * 4;
      const q = (y2 * S + x) * 4;
      s += Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) + Math.abs(data[p + 2] - data[q + 2]);
    }
    return s / (S * 3);
  };
  const colDiffs = [];
  for (let x = 0; x < S - 1; x++) colDiffs.push(colDiff(x, x + 1));
  const rowDiffs = [];
  for (let y = 0; y < S - 1; y++) rowDiffs.push(rowDiff(y, y + 1));
  const p95 = (arr) => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length * 0.95)];
  const median = (arr) => arr.slice().sort((a, b) => a - b)[arr.length >> 1];
  const seamX = colDiff(S - 1, 0);
  const seamY = rowDiff(S - 1, 0);
  const limitX = p95(colDiffs);
  const limitY = p95(rowDiffs);
  const seamless = seamX <= limitX && seamY <= limitY;

  const dir = path.join(opt.out, water.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = `water_${water.id}.png`;
  fs.writeFileSync(path.join(dir, file), encodePng({ width: S, height: S, data, alpha: false }));

  const manifest = {
    id: water.id,
    tier: 'water',
    label: water.name,
    size: [S, S],
    anchor: [0.5, 0.5],
    source: {
      method: 'manual',
      note: `tools/gen-water.mjs 周期噪声生成，四方连续（seed ${opt.seed + index * 7919}）`,
      date: new Date().toISOString().slice(0, 10),
    },
    file,
    tileable: true,
    colors: { base: water.base, light: water.light, dark: water.dark },
    note: '不带 alpha；深浅由引擎材质的透明度控制。',
  };
  fs.writeFileSync(path.join(dir, `${water.id}.manifest.json`), JSON.stringify(manifest, null, 2) + '\n');

  console.log(
    `${seamless ? '✓' : '✗'} ${water.id.padEnd(9)} ${water.name} ${S}×${S}  接缝差 列 ${seamX.toFixed(2)} / 行 ${seamY.toFixed(2)}（图内中位 ${median(colDiffs).toFixed(2)} / ${median(rowDiffs).toFixed(2)}，p95 ${limitX.toFixed(2)} / ${limitY.toFixed(2)}）`,
  );
  if (!seamless) failed = true;
}

process.exit(failed ? 1 : 0);
