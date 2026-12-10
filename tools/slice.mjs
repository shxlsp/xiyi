#!/usr/bin/env node
// 精灵图切片：一张「多姿势精灵图」→ 逐帧抠图 → 规格化缩放对齐 → 自动写 manifest。
// 用法:
//   node tools/slice.mjs --in <sheet.png> --out-dir art/src/char/suguang --id suguang --tier char \
//     --actions idle:1,move:2,attack:2,hit:1,death:2 [--mode keyframe] [--stage trial] \
//     [--size 96x96] [--pad 1] [--tol 34] [--soft 18] [--gray-tol 0] [--erode 0] \
//     [--min-area 1500] [--merge-gap 10] [--merge-ratio 0.2] [--split-max-width 600] [--dry-run]
// 姿势按「先上后下、先左后右」的行优先顺序映射到 --actions 声明的帧序列。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng, estimateBackground, floodBackground, applyMask, findComponents, splitWideComponents, cropComponent, dropSmallBlobs, alphaBBox, cropRegion, scaleAlign, blackToAlpha } from './lib/sprite.mjs';

function parseArgs(argv) {
  const opt = {
    spec: 'art/spec/asset-spec.json',
    mode: 'keyframe',
    pad: 1,
    tol: 34,
    soft: 18,
    grayTol: 0,
    chroma: 18,
    erode: 0,
    minArea: 1500,
    mergeGap: 10,
    mergeRatio: 0.2,
    scaleMode: 'uniform',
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
    else if (a === '--actions') opt.actions = next();
    else if (a === '--mode') opt.mode = next();
    else if (a === '--stage') opt.stage = next();
    else if (a === '--size') opt.size = next();
    else if (a === '--spec') opt.spec = next();
    else if (a === '--pad') opt.pad = +next();
    else if (a === '--tol') opt.tol = +next();
    else if (a === '--soft') opt.soft = +next();
    else if (a === '--gray-tol') opt.grayTol = +next();
    else if (a === '--chroma') opt.chroma = +next();
    else if (a === '--erode') opt.erode = +next();
    else if (a === '--min-area') opt.minArea = +next();
    else if (a === '--merge-gap') opt.mergeGap = +next();
    else if (a === '--merge-ratio') opt.mergeRatio = +next();
    else if (a === '--split-max-width') opt.splitMaxWidth = +next();
    else if (a === '--split-max-cut') opt.splitMaxCut = +next();
    else if (a === '--order') opt.order = next();
    else if (a === '--scale-mode') opt.scaleMode = next();
    else if (a === '--grid') opt.grid = next();
    else if (a === '--frames') opt.frames = +next();
    else if (a === '--black-to-alpha') opt.blackToAlpha = true;
    else if (a === '--no-crop') opt.noCrop = true;
    else if (a === '--model') opt.model = next();
    else if (a === '--date') opt.date = next();
    else if (a === '--dry-run') opt.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log(
        '用法: node tools/slice.mjs --in <sheet.png> --out-dir <dir> --id <id> --tier <tier> --actions idle:1,move:2,...\n' +
          '  [--mode keyframe|strict] [--stage trial] [--size 96x96] [--pad 1] [--tol 34] [--soft 18]\n' +
          '  [--gray-tol 0] [--chroma 18] [--erode 0] [--min-area 1500] [--merge-gap 10] [--merge-ratio 0.2]\n' +
          '  [--order 0,1,2,4,3,...] [--scale-mode uniform|fit] [--dry-run]\n' +
          '  特效（黑底加法混合）: --grid 4x2 --frames 8 [--black-to-alpha] [--no-crop]',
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
  if (!opt.actions && !opt.grid) {
    console.error('缺少 --actions（特效改用 --grid CxR + --frames N）');
    process.exit(2);
  }
  if (!opt.outDir && !opt.dryRun) {
    console.error('缺少 --out-dir（仅 --dry-run 时可省略）');
    process.exit(2);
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

// ---------- 特效模式：网格切分 +（可选）黑底转透明 ----------
// 特效要「加法混合友好」：AI 生成的黑底光效直接转成透明（alpha = max(r,g,b)），
// 引擎里用加法混合时结果与原黑底画面一致，渐变光晕不损失。
// 用固定网格而不是连通域，保证特效中心始终落在帧中心。
if (opt.grid) {
  const [cols, rows] = opt.grid.split('x').map(Number);
  if (!cols || !rows) {
    console.error('--grid 格式应为 列x行，例如 4x2');
    process.exit(2);
  }
  const count = cols * rows;
  if (opt.frames && opt.frames !== count) {
    console.error(`--frames ${opt.frames} 与网格 ${cols}×${rows}=${count} 不一致`);
    process.exit(2);
  }
  const sheet = decodePng(fs.readFileSync(opt.in));
  const [sizeW, sizeH] = opt.size ? opt.size.split('x').map(Number) : tier.sizes[0];
  if (!tier.sizes.some(([w, h]) => w === sizeW && h === sizeH)) {
    console.warn(`! 尺寸 ${sizeW}×${sizeH} 不在 ${opt.tier} 允许列表内（${tier.sizes.map((s) => s.join('×')).join(' / ')}）`);
  }
  const align = tier.anchor === 'sprite' ? 'bottom' : 'center';
  const cellW = Math.floor(sheet.width / cols);
  const cellH = Math.floor(sheet.height / rows);
  console.log(`精灵图 ${sheet.width}×${sheet.height} → 网格 ${cols}×${rows}，单格 ${cellW}×${cellH}${opt.blackToAlpha ? '，黑底转透明' : ''}`);
  if (opt.dryRun) {
    console.log('--dry-run：未写出任何文件。');
    process.exit(0);
  }

  const singleStatic = !tier.animated && count === 1;
  fs.mkdirSync(opt.outDir, { recursive: true });
  const files = [];
  for (let i = 0; i < count; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const cellBox = { minX: c * cellW, minY: r * cellH, maxX: (c + 1) * cellW - 1, maxY: (r + 1) * cellH - 1 };
    let cell = cropRegion(sheet.data, sheet.width, sheet.height, cellBox, 0);
    if (opt.blackToAlpha) {
      cell = { ...cell, data: blackToAlpha(cell.data) };
    } else {
      const est = estimateBackground(cell);
      const cellBg = floodBackground(cell, { bg: est.bg, tol: opt.tol, grayTol: opt.grayTol, chroma: opt.chroma });
      cell = { ...cell, data: applyMask(cell, cellBg, { bg: est.bg, tol: opt.tol, soft: opt.soft, erode: opt.erode }) };
    }
    const cellBox2 = alphaBBox(cell);
    const box = opt.noCrop || !cellBox2 ? { minX: 0, minY: 0, maxX: cell.width - 1, maxY: cell.height - 1 } : cellBox2;
    const result = scaleAlign(cell, box, { w: sizeW, h: sizeH, align, pad: opt.pad });
    // 非动画 tier 的单帧资产按 <prefix>_<id>.png 命名（契约 R1），动画帧才带序号
    const file = singleStatic ? `${tier.prefix}_${opt.id}.png` : `${tier.prefix}_${opt.id}_${String(i).padStart(2, '0')}.png`;
    fs.writeFileSync(path.join(opt.outDir, file), encodePng(result));
    files.push(file);
    console.log(`  ${file}  ← 网格 (${c},${r})`);
  }

  const fxManifest = {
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
      draft: opt.in,
      date: opt.date,
      note: `由精灵图网格切分生成，共 ${count} 帧${opt.blackToAlpha ? '，黑底转透明（加法混合友好）' : ''}`,
    },
    ...(singleStatic ? { file: files[0] } : { frames: files }),
  };
  fs.writeFileSync(path.join(opt.outDir, `${opt.id}.manifest.json`), JSON.stringify(fxManifest, null, 2) + '\n');
  console.log(`\n清单: ${path.join(opt.outDir, `${opt.id}.manifest.json`)}`);
  console.log('下一步: npm run art:check');
  process.exit(0);
}

// 解析 --actions idle:1,move:2 → [{action, count}]
const actionPlan = opt.actions.split(',').map((pair) => {
  const [action, count] = pair.split(':');
  return { action, count: +count };
});
const expected = actionPlan.reduce((sum, a) => sum + a.count, 0);

const img = decodePng(fs.readFileSync(opt.in));
const { bg, borderDev } = estimateBackground(img);
const isBg = floodBackground(img, { bg, tol: opt.tol, grayTol: opt.grayTol, chroma: opt.chroma });
const found = findComponents(img, isBg, {
  minArea: opt.minArea,
  mergeGap: opt.mergeGap,
  mergeMaxRatio: opt.mergeRatio,
  withLabels: Boolean(opt.splitMaxWidth),
});
let comps = opt.splitMaxWidth ? found.comps : found;
const label = opt.splitMaxWidth ? found.label : null;
if (opt.splitMaxWidth) {
  const before = comps.length;
  comps = splitWideComponents(img, comps, label, {
    maxWidth: opt.splitMaxWidth,
    ...(opt.splitMaxCut ? { maxCutRatio: opt.splitMaxCut } : {}),
  });
  if (comps.length !== before) console.log(`粘连切分: ${before} → ${comps.length} 个姿势（阈值宽度 ${opt.splitMaxWidth}）`);
}

console.log(`精灵图 ${img.width}×${img.height}，背景色估计 rgb(${bg.join(',')})，边缘平整度 ${borderDev.toFixed(1)}`);
console.log(`检测到 ${comps.length} 个姿势（期望 ${expected}）`);
comps.forEach((c, i) => {
  console.log(`  #${String(i).padStart(2, '0')}  ${c.maxX - c.minX + 1}×${c.maxY - c.minY + 1} @ (${c.minX},${c.minY})  面积 ${c.area}`);
});

if (comps.length !== expected) {
  console.error(
    `\n姿势数量不符。请调整 --min-area（当前 ${opt.minArea}）/ --merge-gap（当前 ${opt.mergeGap}）/ --merge-ratio，\n` +
      '或用 --dry-run 先看检测结果；若姿势粘连或被裁切，建议重新生成精灵图（要求角色之间留出明显空隙）。',
  );
  process.exit(1);
}
if (opt.dryRun) {
  console.log('\n--dry-run：未写出任何文件。');
  process.exit(0);
}

// 帧序重排（例如攻击帧需要「先蓄力再出手」）
let ordered = comps;
let sourceIdx = comps.map((_, i) => i);
if (opt.order) {
  const idx = opt.order.split(',').map((v) => +v);
  if (idx.length !== expected) {
    console.error(`--order 长度 ${idx.length} 与期望帧数 ${expected} 不一致`);
    process.exit(1);
  }
  if (idx.some((i) => !Number.isInteger(i) || i < 0 || i >= comps.length)) {
    console.error(`--order 含越界索引（有效范围 0–${comps.length - 1}）`);
    process.exit(1);
  }
  ordered = idx.map((i) => comps[i]);
  sourceIdx = idx;
  console.log(`帧序重排: ${idx.join(' → ')}`);
}

// 帧序列映射
const frames = [];
for (const { action, count } of actionPlan) {
  for (let i = 0; i < count; i++) frames.push({ action, index: i });
}

const [sizeW, sizeH] = opt.size ? opt.size.split('x').map(Number) : tier.sizes[0];
if (!tier.sizes.some(([w, h]) => w === sizeW && h === sizeH)) {
  console.warn(`! 尺寸 ${sizeW}×${sizeH} 不在 ${opt.tier} 的允许列表内（${tier.sizes.map((s) => s.join('×')).join(' / ')}）`);
}
const align = tier.anchor === 'sprite' ? 'bottom' : 'center';

// 统一缩放：所有帧共用同一个缩放系数，避免「带伸出武器的姿势」把角色压小
let fixedScale = null;
if (opt.scaleMode === 'uniform') {
  const maxW = Math.max(...ordered.map((c) => c.maxX - c.minX + 1));
  const maxH = Math.max(...ordered.map((c) => c.maxY - c.minY + 1));
  fixedScale = Math.min((sizeW - opt.pad * 2) / maxW, (sizeH - opt.pad * 2) / maxH);
  console.log(`统一缩放: 最大姿势 ${maxW}×${maxH} → 系数 ${fixedScale.toFixed(4)}`);
}

const rgba = applyMask(img, isBg, { bg, tol: opt.tol, soft: opt.soft, erode: opt.erode });
fs.mkdirSync(opt.outDir, { recursive: true });

const manifest = {
  id: opt.id,
  tier: opt.tier,
  ...(opt.stage ? { stage: opt.stage } : {}),
  mode: opt.mode,
  fps: spec.fps,
  anchor: spec.anchors[tier.anchor],
  size: [sizeW, sizeH],
  palette: 'default',
  source: {
    method: 'ai+manual',
    model: opt.model,
    draft: opt.in,
    date: opt.date,
    note: `由精灵图切片生成，共 ${expected} 帧`,
  },
  actions: {},
};

console.log('');
frames.forEach((frame, i) => {
  const comp = ordered[i];
  let cropped = label
    ? cropComponent(rgba, img.width, img.height, comp, label)
    : cropRegion(rgba, img.width, img.height, comp, 0);
  if (label) {
    const cleaned = dropSmallBlobs(cropped);
    cropped = cleaned;
    if (cleaned.dropped) console.log(`  （${frame.action}_${frame.index} 去掉 ${cleaned.dropped} 个邻帧残片）`);
  }
  const bbox = alphaBBox(cropped);
  const result = scaleAlign(cropped, bbox, { w: sizeW, h: sizeH, align, pad: opt.pad, fixedScale });
  const file = `${tier.prefix}_${opt.id}_${frame.action}_${String(frame.index).padStart(2, '0')}.png`;
  fs.writeFileSync(path.join(opt.outDir, file), encodePng(result));
  if (!manifest.actions[frame.action]) manifest.actions[frame.action] = [];
  manifest.actions[frame.action].push(file);
  console.log(`  ${file}  ← 姿势 #${String(sourceIdx[i]).padStart(2, '0')}（${comp.maxX - comp.minX + 1}×${comp.maxY - comp.minY + 1}）`);
});

fs.writeFileSync(path.join(opt.outDir, `${opt.id}.manifest.json`), JSON.stringify(manifest, null, 2) + '\n');
console.log(`\n清单: ${path.join(opt.outDir, `${opt.id}.manifest.json`)}`);
console.log('下一步: npm run art:check');
