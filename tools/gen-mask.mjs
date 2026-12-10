#!/usr/bin/env node
// 生成低洼遮罩：按 GDD 8.5 各层「低洼块数 + 占战场比例」生成 750×800 遮罩与几何数据。
// 用法: node tools/gen-mask.mjs [--out art/src/mask] [--seed 20261209] [--only qiantan,wujiao] [--debug]
// 输出: art/src/mask/<层>/mask_<层>.png      白色不透明 = 水域，透明 = 陆地，边缘羽化
//       art/src/mask/<层>/<层>.manifest.json  含 basins 椭圆参数（战场中心坐标系），玩法侧可直接用
// 遮罩是玩法数据而不是「画」出来的：占比必须命中 GDD，所以用脚本生成而不是 AI 生图。
// GDD 只规定「块数 + 合计占比」，没要求互不重叠——重叠的两块会连成一片水域，这是允许的。
// 做法：先按目标占比反推每块的最终半径，再按最终半径找位置（边距与块间距都在最终尺寸上校验）。
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from './png.mjs';

const W = 750;
const H = 800;
const MARGIN = 40; // 水域离战场边缘的最小距离
const FEATHER = 10; // 边缘羽化宽度（px）
const SHAPE_MAX = 1.2; // 不规则边界相对椭圆的最大外扩
const OVERLAP_FACTOR = 0.55; // 两块水域中心距离下限（相对两者最大半径之和），低于此值视为同一块

/** GDD 8.5：块数与占比。GDD 未给占比的层按 35% 拟定。 */
const LAYERS = [
  { id: 'qiantan', name: '浅滩', basins: 2, pct: 30, water: 'shallow' },
  { id: 'chenchuanlin', name: '沉船林', basins: 3, pct: 35, water: 'deep' },
  { id: 'wujiao', name: '雾礁', basins: 3, pct: 35, water: 'deep', note: 'GDD 未给占比，按 35% 拟定' },
  { id: 'guixu', name: '归墟裂谷', basins: 3, pct: 35, water: 'black', note: 'GDD 未给占比，按 35% 拟定；本层低洼为黑水' },
  { id: 'ximu', name: '汐母遗骸', basins: 4, pct: 45, water: 'shallow', note: '发光水域，暂用浅水贴图 + 金色高光' },
];

function parseArgs(argv) {
  const opt = { out: 'art/src/mask', seed: 20261209, only: null, debug: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opt.out = argv[++i];
    else if (a === '--seed') opt.seed = +argv[++i];
    else if (a === '--only') opt.only = argv[++i].split(',').filter(Boolean);
    else if (a === '--debug') opt.debug = true;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/gen-mask.mjs [--out art/src/mask] [--seed 20261209] [--only qiantan] [--debug]');
      process.exit(0);
    }
  }
  return opt;
}

/** 可复现随机数 */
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

function hash(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** 归一化椭圆距离 + 角度调制的边界（不规则但仍是椭圆骨架，玩法可用椭圆近似） */
function shapeAt(b, x, y) {
  const dx = x - b.cx;
  const dy = y - b.cy;
  const cos = Math.cos(-b.rot);
  const sin = Math.sin(-b.rot);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  const u = Math.hypot(lx / b.rx, ly / b.ry);
  const theta = Math.atan2(ly / b.ry, lx / b.rx);
  const m = 1 + 0.1 * Math.sin(2 * theta + b.p1) + 0.06 * Math.sin(3 * theta + b.p2) + 0.04 * Math.sin(5 * theta + b.p3);
  return { u, m, edge: (m - u) * Math.min(b.rx, b.ry) }; // edge > 0 = 水域内，近似为到边界的像素距离
}

/** 按每块的目标面积反推半径后放置：边距与块间距都在最终尺寸上校验 */
function placeBasins(rand, count, areaPer) {
  const basins = [];
  for (let i = 0; i < count; i++) {
    let placed = null;
    for (let attempt = 0; attempt < 300 && !placed; attempt++) {
      const aspect = 0.62 + rand() * 0.3;
      const rx = Math.sqrt(areaPer / (Math.PI * aspect));
      const ry = rx * aspect;
      const maxR = Math.max(rx, ry) * SHAPE_MAX;
      const roomX = W - 2 * (MARGIN + maxR);
      const roomY = H - 2 * (MARGIN + maxR);
      if (roomX <= 0 || roomY <= 0) return null; // 这个尺寸下根本放不进
      const cx = MARGIN + maxR + rand() * roomX;
      const cy = MARGIN + maxR + rand() * roomY;
      const cand = { cx, cy, rx, ry, rot: rand() * Math.PI, p1: rand() * 6.28, p2: rand() * 6.28, p3: rand() * 6.28 };
      const ok = basins.every(
        (o) => Math.hypot(o.cx - cx, o.cy - cy) >= OVERLAP_FACTOR * (Math.max(o.rx, o.ry) + Math.max(rx, ry)),
      );
      if (ok) placed = cand;
    }
    if (!placed) return null;
    basins.push(placed);
  }
  return basins;
}

function coverage(basins, step) {
  let inside = 0;
  let total = 0;
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      total++;
      for (const b of basins) {
        if (shapeAt(b, x, y).edge > 0) {
          inside++;
          break;
        }
      }
    }
  }
  return (inside / total) * 100;
}

const opt = parseArgs(process.argv.slice(2));
let failed = false;

for (const layer of LAYERS) {
  if (opt.only && !opt.only.includes(layer.id)) continue;
  const rand = mulberry32(opt.seed + hash(layer.id));

  // 扫描面积修正系数：占比随系数增大而增大，取「能放下且最接近目标占比」的系数。
  // 先粗扫，再在命中值附近细扫，避免随机放置带来的 ±1% 偏差。
  const areaTotal = (layer.pct / 100) * W * H;
  let best = null;
  let tried = 0;
  const scan = (from, to, step) => {
    for (let c = from; c >= to; c -= step) {
      let cand = null;
      for (let attempt = 0; attempt < 40 && !cand; attempt++) {
        tried++;
        cand = placeBasins(rand, layer.basins, (areaTotal / layer.basins) * c);
      }
      if (!cand) continue;
      const cov = coverage(cand, 4);
      if (!best || Math.abs(cov - layer.pct) < Math.abs(best.cov - layer.pct)) best = { basins: cand, cov, c };
      if (cov < layer.pct - 2) break; // 再小就够不到目标占比了
    }
  };
  scan(1.5, 0.7, 0.02);
  if (best) scan(best.c + 0.06, best.c - 0.06, 0.005);

  if (!best || Math.abs(best.cov - layer.pct) > 1.0) {
    console.error(`✗ ${layer.id}: 无法在约束内命中 ${layer.pct}% 占比（尝试 ${tried} 次放置）`);
    failed = true;
    continue;
  }
  if (opt.debug) {
    console.log(`  [debug] ${layer.id} 面积系数 c=${best.c.toFixed(3)}，粗算占比 ${best.cov.toFixed(2)}%，尝试放置 ${tried} 次`);
  }

  const basins = best.basins;

  // 渲染：白色 + alpha 表达水域
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let edge = -Infinity;
      for (const b of basins) edge = Math.max(edge, shapeAt(b, x, y).edge);
      const a = Math.max(0, Math.min(1, edge / FEATHER));
      const p = (y * W + x) * 4;
      data[p] = 255;
      data[p + 1] = 255;
      data[p + 2] = 255;
      data[p + 3] = Math.round(a * 255);
    }
  }

  const dir = path.join(opt.out, layer.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = `mask_${layer.id}.png`;
  fs.writeFileSync(path.join(dir, file), encodePng({ width: W, height: H, data }));

  const cov = +coverage(basins, 1).toFixed(2);
  const manifest = {
    id: layer.id,
    tier: 'mask',
    layer: layer.name,
    size: [W, H],
    anchor: [0.5, 0.5],
    source: {
      method: 'manual',
      note: `tools/gen-mask.mjs 按 GDD 8.5 生成（块数 ${layer.basins}，目标占比 ${layer.pct}%，seed ${opt.seed}）`,
      date: new Date().toISOString().slice(0, 10),
    },
    file,
    water: layer.water,
    coveragePct: cov,
    basins: basins.map((b) => ({
      cx: +(b.cx - W / 2).toFixed(1),
      cy: +(b.cy - H / 2).toFixed(1),
      rx: +b.rx.toFixed(1),
      ry: +b.ry.toFixed(1),
      rot: +b.rot.toFixed(3),
    })),
    coords: 'basins 使用战场中心坐标系（原点 = 战场中心，x 向右，y 向下）；像素坐标 = (cx + 375, cy + 400)。',
    note: [
      layer.note,
      '渲染用遮罩 alpha，判定可用 basins 椭圆近似（边界另有约 ±20% 的不规则起伏）。',
      '同一张遮罩可做镜像 / 旋转 / 平移得到多个房间模板变体，无需额外美术。',
    ]
      .filter(Boolean)
      .join('；'),
  };
  fs.writeFileSync(path.join(dir, `${layer.id}.manifest.json`), JSON.stringify(manifest, null, 2) + '\n');

  console.log(
    `✓ ${layer.id.padEnd(13)} ${layer.name.padEnd(6)} ${layer.basins} 块 / 占比 ${cov}%（目标 ${layer.pct}%）/ ${layer.water}`,
  );
}

process.exit(failed ? 1 : 0);
