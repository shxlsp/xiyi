#!/usr/bin/env node
// 战场合成预览：把「底图 + 低洼遮罩 + 水面贴图」按运行时的方式叠起来，验证三者对位与观感。
// 用法: node tools/preview-scene.mjs --layer qiantan [--out art-draft/preview/scene_qiantan.png] [--show-basins]
// 叠加规则与引擎一致：水域处按遮罩 alpha 混入水面贴图（平铺），透明度按水型取值。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';

const WATER = {
  shallow: { id: 'qianshui', opacity: 0.55 },
  deep: { id: 'shenshui', opacity: 0.78 },
  black: { id: 'heishui', opacity: 0.92 },
};

function parseArgs(argv) {
  const opt = { layer: null, out: null, showBasins: false, src: 'art/src' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--layer') opt.layer = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--src') opt.src = argv[++i];
    else if (a === '--show-basins') opt.showBasins = true;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/preview-scene.mjs --layer qiantan [--out <png>] [--show-basins]');
      process.exit(0);
    }
  }
  if (!opt.layer) {
    console.error('缺少 --layer');
    process.exit(2);
  }
  if (!opt.out) opt.out = `art-draft/preview/scene_${opt.layer}.png`;
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const layer = opt.layer;

const bg = decodePng(fs.readFileSync(path.join(opt.src, 'bg', layer, `bg_${layer}.png`)));
const maskManifest = JSON.parse(fs.readFileSync(path.join(opt.src, 'mask', layer, `${layer}.manifest.json`), 'utf8'));
const mask = decodePng(fs.readFileSync(path.join(opt.src, 'mask', layer, maskManifest.file)));
const waterType = WATER[maskManifest.water] || WATER.shallow;
const tile = decodePng(fs.readFileSync(path.join(opt.src, 'water', waterType.id, `water_${waterType.id}.png`)));

const W = bg.width;
const H = bg.height;
const out = new Uint8Array(W * H * 4);

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    const a = (mask.data[p + 3] / 255) * waterType.opacity;
    const t = ((y % tile.height) * tile.width + (x % tile.width)) * 4;
    for (let c = 0; c < 3; c++) {
      out[p + c] = Math.round(bg.data[p + c] * (1 - a) + tile.data[t + c] * a);
    }
    out[p + 3] = 255;
  }
}

// 可选：把清单里的 basins 椭圆画出来，验证几何数据与遮罩是否一致
if (opt.showBasins && maskManifest.basins) {
  for (const b of maskManifest.basins) {
    const cx = b.cx + W / 2;
    const cy = b.cy + H / 2;
    for (let deg = 0; deg < 360; deg += 0.5) {
      const t = (deg * Math.PI) / 180;
      const lx = Math.cos(t) * b.rx;
      const ly = Math.sin(t) * b.ry;
      const x = Math.round(cx + lx * Math.cos(b.rot) - ly * Math.sin(b.rot));
      const y = Math.round(cy + lx * Math.sin(b.rot) + ly * Math.cos(b.rot));
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const p = (y * W + x) * 4;
      out[p] = 255;
      out[p + 1] = 247;
      out[p + 2] = 119;
    }
  }
}

fs.mkdirSync(path.dirname(opt.out), { recursive: true });
fs.writeFileSync(opt.out, encodePng({ width: W, height: H, data: out, alpha: false }));
console.log(
  `✓ ${layer}: 底图 ${W}×${H} + 遮罩 ${maskManifest.basins.length} 块（${maskManifest.coveragePct}%）+ ${maskManifest.water} 水面 → ${opt.out}`,
);
