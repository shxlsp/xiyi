#!/usr/bin/env node
// 满版图（活动 Banner / 事件插画 / 图鉴插画 / 抽奖动画）：不抠图，按目标比例裁切 + 缩放到目标尺寸。
// 与 tools/slice.mjs 的区别：slice 做「抠图 + 透明底」，fullbleed 做「满版裁切 + 缩放」，保留整幅画面。
// 用法:
//   node tools/fullbleed.mjs --in <png> --out-dir art/src/illf/<id> --id <id> --tier illf --size 750x300 \
//     [--grid CxR] [--frames N] [--anchor center|top|bottom|left|right] [--stage trial] \
//     [--model seedream] [--note "..."] [--dry-run]
// --grid 存在时按网格切多帧（抽奖动画），否则输出单张 <prefix>_<id>.png。
// --cell N：与 --grid 合用，只取第 N 格作为单张资产（一张图里排了多件独立资产时用）。
// --trim auto：自动裁掉每格四周的纯黑分隔带（AI 画图时会在格与格之间留黑条）。
// --append：把本次的帧追加到 <out-dir> 里已有的同名清单（多张图拼成一组动画时用），帧序号接着已有帧数往后排。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';
import { cropRegion, scaleAlign } from './lib/sprite.mjs';

function parseArgs(argv) {
  const opt = {
    spec: 'art/spec/asset-spec.json',
    anchor: 'center',
    trim: 'off',
    model: 'seedream',
    date: new Date().toISOString().slice(0, 10),
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--in') opt.in = next();
    else if (a === '--out-dir') opt.outDir = next();
    else if (a === '--id') opt.id = next();
    else if (a === '--tier') opt.tier = next();
    else if (a === '--size') opt.size = next();
    else if (a === '--grid') opt.grid = next();
    else if (a === '--frames') opt.frames = +next();
    else if (a === '--anchor') opt.anchor = next();
    else if (a === '--trim') opt.trim = next();
    else if (a === '--cell') opt.cell = +next();
    else if (a === '--append') opt.append = true;
    else if (a === '--stage') opt.stage = next();
    else if (a === '--spec') opt.spec = next();
    else if (a === '--model') opt.model = next();
    else if (a === '--date') opt.date = next();
    else if (a === '--note') opt.note = next();
    else if (a === '--dry-run') opt.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log(
        '用法: node tools/fullbleed.mjs --in <png> --out-dir <dir> --id <id> --tier <tier> --size WxH\n' +
          '  [--grid CxR] [--frames N] [--cell N] [--trim auto|off] [--append] [--anchor center|top|bottom|left|right] [--stage trial]\n' +
          '  [--model seedream] [--note "..."] [--dry-run]',
      );
      process.exit(0);
    }
  }
  for (const k of ['in', 'id', 'tier']) {
    if (!opt[k]) {
      console.error(`缺少 --${k}`);
      process.exit(2);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const spec = JSON.parse(fs.readFileSync(opt.spec, 'utf8'));
const tier = spec.tiers[opt.tier];
if (!tier) {
  console.error(`未知的 tier "${opt.tier}"（可选: ${Object.keys(spec.tiers).join(' / ')}）`);
  process.exit(2);
}
if (tier.alpha) {
  console.error(`tier "${opt.tier}" 要求透明底，满版图请用 alpha=false 的 tier（如 illf / gacha）`);
  process.exit(2);
}

const [sizeW, sizeH] = opt.size ? opt.size.split('x').map(Number) : tier.sizes[0];
if (!tier.sizes.some(([w, h]) => w === sizeW && h === sizeH)) {
  console.warn(`! 尺寸 ${sizeW}×${sizeH} 不在 ${opt.tier} 允许列表内（${tier.sizes.map((s) => s.join('×')).join(' / ')}）`);
}

const sheet = decodePng(fs.readFileSync(opt.in));
const cols = opt.grid ? +opt.grid.split('x')[0] : 1;
const rows = opt.grid ? +opt.grid.split('x')[1] : 1;
const gridCount = cols * rows;
if (opt.frames && opt.frames !== gridCount) {
  console.error(`--frames ${opt.frames} 与网格 ${cols}×${rows}=${gridCount} 不一致`);
  process.exit(2);
}
if (opt.cell !== undefined && (opt.cell < 0 || opt.cell >= gridCount)) {
  console.error(`--cell ${opt.cell} 超出网格范围 0–${gridCount - 1}`);
  process.exit(2);
}
const single = opt.cell !== undefined;
const count = single ? 1 : gridCount;
const cellW = Math.floor(sheet.width / cols);
const cellH = Math.floor(sheet.height / rows);
console.log(
  `满版图 ${sheet.width}×${sheet.height} → 网格 ${cols}×${rows}，单格 ${cellW}×${cellH} → ${sizeW}×${sizeH}（${opt.anchor} 裁切${opt.trim === 'auto' ? '，自动去黑边' : ''}${single ? `，只取第 ${opt.cell} 格` : ''}）`,
);
if (opt.dryRun) {
  console.log('--dry-run：未写出任何文件。');
  process.exit(0);
}

/** 按目标比例裁切：srcW×srcH → 目标比例，anchor 决定保留哪一侧 */
function cropToAspect(box) {
  const sw = box.maxX - box.minX + 1;
  const sh = box.maxY - box.minY + 1;
  const want = sizeW / sizeH;
  const have = sw / sh;
  let { minX, minY, maxX, maxY } = box;
  if (have > want) {
    const keepW = Math.round(sh * want);
    const slack = sw - keepW;
    const off = opt.anchor === 'left' ? 0 : opt.anchor === 'right' ? slack : Math.round(slack / 2);
    minX += off;
    maxX = minX + keepW - 1;
  } else if (have < want) {
    const keepH = Math.round(sw / want);
    const slack = sh - keepH;
    const off = opt.anchor === 'top' ? 0 : opt.anchor === 'bottom' ? slack : Math.round(slack / 2);
    minY += off;
    maxY = minY + keepH - 1;
  }
  return { minX, minY, maxX, maxY };
}

/** 一行（horizontal=true）或一列（false）是否「整条纯黑」（AI 画的分隔带） */
function isBlackLine(box, horizontal) {
  const [tFrom, tTo, uFrom, uTo] = horizontal
    ? [box.minX, box.maxX, box.minY, box.maxY] // t 走 x，u 走 y
    : [box.minY, box.maxY, box.minX, box.maxX]; // t 走 y，u 走 x
  for (let t = tFrom; t <= tTo; t++) {
    for (let u = uFrom; u <= uTo; u++) {
      const x = horizontal ? t : u;
      const y = horizontal ? u : t;
      const p = (y * sheet.width + x) * 4;
      if (Math.max(sheet.data[p], sheet.data[p + 1], sheet.data[p + 2]) > 24) return false;
    }
  }
  return true;
}

/** 裁掉四边的纯黑分隔带 */
function trimBlack(box) {
  let { minX, minY, maxX, maxY } = box;
  let guard = 0;
  while (guard++ < 200) {
    if (maxY - minY < 16 || maxX - minX < 16) break;
    if (isBlackLine({ minX, minY, maxX, maxY: minY }, true)) minY++;
    else if (isBlackLine({ minX, minY: maxY, maxX, maxY }, true)) maxY--;
    else if (isBlackLine({ minX, minY, maxX: minX, maxY }, false)) minX++;
    else if (isBlackLine({ minX: maxX, minY, maxX, maxY }, false)) maxX--;
    else break;
  }
  return { minX, minY, maxX, maxY };
}

fs.mkdirSync(opt.outDir, { recursive: true });
const manifestPath = path.join(opt.outDir, `${opt.id}.manifest.json`);
let existing = null;
if (opt.append && fs.existsSync(manifestPath)) {
  existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(existing.frames) || existing.frames.length === 0) {
    console.error(`--append：${manifestPath} 里没有可追加的 frames`);
    process.exit(2);
  }
}
const offset = existing ? existing.frames.length : 0;
const files = [];
for (let i = 0; i < count; i++) {
  const idx = single ? opt.cell : i;
  const c = idx % cols;
  const r = Math.floor(idx / cols);
  let cellBox = { minX: c * cellW, minY: r * cellH, maxX: (c + 1) * cellW - 1, maxY: (r + 1) * cellH - 1 };
  if (opt.trim === 'auto') {
    const trimmed = trimBlack(cellBox);
    if (trimmed.minX !== cellBox.minX || trimmed.minY !== cellBox.minY || trimmed.maxX !== cellBox.maxX || trimmed.maxY !== cellBox.maxY) {
      console.log(`  第 ${idx} 格去黑边: ${cellBox.maxX - cellBox.minX + 1}×${cellBox.maxY - cellBox.minY + 1} → ${trimmed.maxX - trimmed.minX + 1}×${trimmed.maxY - trimmed.minY + 1}`);
      cellBox = trimmed;
    }
  }
  const box = cropToAspect(cellBox);
  const cell = cropRegion(sheet.data, sheet.width, sheet.height, box, 0);
  const full = { minX: 0, minY: 0, maxX: cell.width - 1, maxY: cell.height - 1 };
  const result = scaleAlign(cell, full, { w: sizeW, h: sizeH, fit: 'contain', align: 'center', pad: 0 });
  const file = count === 1 && !existing ? `${tier.prefix}_${opt.id}.png` : `${tier.prefix}_${opt.id}_${String(offset + i).padStart(2, '0')}.png`;
  // alpha=false 的 tier（满版插画 / 抽奖动画）写 RGB，不带 alpha 通道（契约 R3）
  fs.writeFileSync(path.join(opt.outDir, file), encodePng({ ...result, alpha: tier.alpha !== false }));
  files.push(file);
  console.log(`  ${file}  ← 网格 (${c},${r})`);
}

const allFiles = existing ? [...existing.frames, ...files] : files;
const manifest = {
  id: opt.id,
  tier: opt.tier,
  ...(opt.stage ? { stage: opt.stage } : {}),
  fps: spec.fps,
  anchor: spec.anchors[tier.anchor],
  size: [sizeW, sizeH],
  palette: 'default',
  source: {
    method: 'ai+manual',
    model: opt.model,
    draft: existing ? existing.source.draft : opt.in,
    ...(existing ? { drafts: [...(existing.source.drafts || [existing.source.draft]), opt.in] } : {}),
    date: opt.date,
    note:
      opt.note ||
      `由满版图${count > 1 || existing ? `网格 ${cols}×${rows} 切分` : '裁切'}生成，共 ${allFiles.length} 帧，不抠图（满版画面）`,
  },
  ...(allFiles.length === 1 ? { file: allFiles[0] } : { frames: allFiles }),
};
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`\n清单: ${path.join(opt.outDir, `${opt.id}.manifest.json`)}`);
