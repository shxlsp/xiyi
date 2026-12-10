#!/usr/bin/env node
// 装饰 / 障碍物精灵图切片：一张「多物件精灵图」→ 每件一个独立资产（各自目录、尺寸与清单）。
// 与 slice.mjs 的区别：slice 面向「同一角色的多个动作帧」（统一缩放 + 动作命名），
// props 面向「一张图里的多个不同物件」（每件独立缩放到自己的目标尺寸，静态单帧）。
// 用法:
//   node tools/props.mjs --in <sheet.png> --spec <json> [--out art/src] [--tol 34] [--soft 18]
//     [--gray-tol 0] [--chroma 18] [--erode 0] [--stage trial] [--model seedream]
// spec: { "grid": "3x2", "items": [{ "id", "cell", "size", "tier": "deco", "label": "搁浅渔船" }] }
//   cell 为行优先序号（0 起）；size 为该件的目标边长（正方形），也可写成 [宽, 高]（HUD 这类非正方形组件）。
//   tier.anchor 为 ui 时按中心对齐，sprite 按脚底对齐。
//   --components：连通域模式。AI 画的物件常跨格（横条会伸进邻格），网格切分会切错；
//     改用「整张图抠背景 → 找连通域 → 行优先排序 → 按 items 顺序逐件裁切」，并清掉邻件像素。
//     items 可写 comp 指定取第几个连通域（默认按 items 顺序），一张图里只取部分物件时用。
//     配套参数 --min-area（默认 800，丢弃碎屑）、--merge-gap（默认 12，合并分离的小部件）、--merge-ratio（默认 0.2）。
//   --cells：按格归组模式（图标用）。图标常有分离部件（风纹、同心环、水花），纯连通域会把一个图标拆成几块；
//     网格又会切到邻格像素。做法：找连通域 → 按质心归到所在格子 → 同一格内的所有连通域合成一件，邻格像素清掉。
//   spec.cellRegion: [y0, y1]（格子高度百分比）配合 --cells 使用，只取用包围盒与该区间有交集的连通域——
//     用于排除 AI 画在格子底部的文字标签（装备图标 B 那张就带了中文标签）。
//   items[].cellRegion：单格覆盖 spec.cellRegion（同一张图上下两行的标签位置不同时用）。
//   --min-thick N：丢掉最窄边 < N 像素的细条连通域（格子之间的浅灰分隔线）。
//   --cell-bg：按格估计背景（AI 在个别格子里画了略深 / 略浅的灰色面板或暗角时用）。
//   --dump-comps：打印每个连通域的包围盒 / 面积 / 归属格子 / 相对 y 区间与保留与否，用于调 cellRegion。
//   --key-all：除边缘连通背景外，把整张图里所有接近底色的像素都抠掉——用于「空心边框」类组件（内部镂空处与底色相同，但被边框挡住连不通）。
import fs from 'node:fs';
import path from 'node:path';
import {
  decodePng,
  encodePng,
  estimateBackground,
  floodBackground,
  applyMask,
  alphaBBox,
  cropRegion,
  scaleAlign,
  findComponents,
} from './lib/sprite.mjs';

// 空心边框的内部镂空区域：不贴边的最大透明连通域。返回目标像素坐标 [x, y, w, h]，供代码画填充色。
function measureInner(img) {
  const { width, height, data } = img;
  const total = width * height;
  const seen = new Uint8Array(total);
  let best = null;
  for (let start = 0; start < total; start++) {
    if (seen[start] || data[start * 4 + 3] !== 0) continue;
    const st = [start];
    seen[start] = 1;
    let area = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let touches = false;
    while (st.length) {
      const i = st.pop();
      const x = i % width;
      const y = (i - x) / width;
      area++;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touches = true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = ny * width + nx;
        if (seen[ni] || data[ni * 4 + 3] !== 0) continue;
        seen[ni] = 1;
        st.push(ni);
      }
    }
    if (!touches && (!best || area > best.area)) best = { area, minX, minY, maxX, maxY };
  }
  if (!best || best.area < total * 0.02) return null;
  return [best.minX, best.minY, best.maxX - best.minX + 1, best.maxY - best.minY + 1];
}

function parseArgs(argv) {
  const opt = {
    specFile: 'art/spec/asset-spec.json',
    out: 'art/src',
    tol: 34,
    soft: 18,
    grayTol: 0,
    chroma: 18,
    erode: 0,
    minArea: 800,
    minThick: 0,
    mergeGap: 12,
    mergeRatio: 0.2,
    model: 'seedream',
    date: new Date().toISOString().slice(0, 10),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--in') opt.in = next();
    else if (a === '--spec') opt.spec = next();
    else if (a === '--asset-spec') opt.specFile = next();
    else if (a === '--out') opt.out = next();
    else if (a === '--tol') opt.tol = +next();
    else if (a === '--soft') opt.soft = +next();
    else if (a === '--gray-tol') opt.grayTol = +next();
    else if (a === '--chroma') opt.chroma = +next();
    else if (a === '--erode') opt.erode = +next();
    else if (a === '--stage') opt.stage = next();
    else if (a === '--model') opt.model = next();
    else if (a === '--date') opt.date = next();
    else if (a === '--key-all') opt.keyAll = true;
    else if (a === '--components') opt.components = true;
    else if (a === '--cells') opt.cells = true;
    else if (a === '--dump-comps') opt.dumpComps = true;
    else if (a === '--cell-bg') opt.cellBg = true;
    else if (a === '--min-thick') opt.minThick = +next();
    else if (a === '--min-area') opt.minArea = +next();
    else if (a === '--merge-gap') opt.mergeGap = +next();
    else if (a === '--merge-ratio') opt.mergeRatio = +next();
    else {
      console.error(`未知参数 ${a}`);
      process.exit(2);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
if (!opt.in || !opt.spec) {
  console.error('用法: node tools/props.mjs --in <sheet.png> --spec <json> [--out art/src]');
  process.exit(2);
}

const assetSpec = JSON.parse(fs.readFileSync(opt.specFile, 'utf8'));
const spec = JSON.parse(fs.readFileSync(opt.spec, 'utf8'));
const [cols, rows] = String(spec.grid).split('x').map(Number);
if (!cols || !rows) {
  console.error('spec.grid 格式应为 列x行，例如 3x2');
  process.exit(2);
}

const sheet = decodePng(fs.readFileSync(opt.in));
const cellW = Math.floor(sheet.width / cols);
const cellH = Math.floor(sheet.height / rows);
// 背景色整张图估一次：单格里物件可能占满边框，逐格估计会估错
const est = estimateBackground(sheet);
console.log(
  `精灵图 ${sheet.width}×${sheet.height} → 网格 ${cols}×${rows}，单格 ${cellW}×${cellH}，背景 rgb(${est.bg.join(',')})`,
);

/**
 * 按格估计背景并抠图：AI 常在个别格子里画出一块略深 / 略浅的灰色面板或暗角，
 * 全局背景估计会漏掉它，物件就会和面板连成一片、把包围盒撑大。按格估计可解决。
 */
function cellBackgroundMask(sheet, cols, rows, cellW, cellH, opt) {
  const isBgAll = new Uint8Array(sheet.width * sheet.height);
  const bgs = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const y0 = r * cellH;
      const w = Math.min(cellW, sheet.width - x0);
      const h = Math.min(cellH, sheet.height - y0);
      const sub = { width: w, height: h, data: new Uint8Array(w * h * 4) };
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const src = ((y0 + y) * sheet.width + x0 + x) * 4;
          const dst = (y * w + x) * 4;
          sub.data[dst] = sheet.data[src];
          sub.data[dst + 1] = sheet.data[src + 1];
          sub.data[dst + 2] = sheet.data[src + 2];
          sub.data[dst + 3] = sheet.data[src + 3];
        }
      }
      const e = estimateBackground(sub);
      bgs.push(e.bg);
      const m = floodBackground(sub, { bg: e.bg, tol: opt.tol, grayTol: opt.grayTol, chroma: opt.chroma });
      if (opt.keyAll) {
        const bgLuma = 0.299 * e.bg[0] + 0.587 * e.bg[1] + 0.114 * e.bg[2];
        for (let i = 0; i < m.length; i++) {
          if (m[i]) continue;
          const q = i * 4;
          const rr = sub.data[q];
          const gg = sub.data[q + 1];
          const bb = sub.data[q + 2];
          let cand = Math.hypot(rr - e.bg[0], gg - e.bg[1], bb - e.bg[2]) <= opt.tol;
          if (!cand && opt.grayTol > 0) {
            const cc = Math.max(rr, gg, bb) - Math.min(rr, gg, bb);
            if (cc <= opt.chroma && Math.abs(0.299 * rr + 0.587 * gg + 0.114 * bb - bgLuma) <= opt.grayTol) cand = true;
          }
          if (cand) m[i] = 1;
        }
      }
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (m[y * w + x]) isBgAll[(y0 + y) * sheet.width + x0 + x] = 1;
        }
      }
    }
  }
  return { isBgAll, bgs };
}

let cells = null;
if (opt.components || opt.cells) {
  let isBgAll;
  if (opt.cellBg) {
    const res = cellBackgroundMask(sheet, cols, rows, cellW, cellH, opt);
    isBgAll = res.isBgAll;
    console.log(`按格估计背景：${res.bgs.map((b) => `rgb(${b.join(',')})`).join(' ')}`);
  } else {
    isBgAll = floodBackground(sheet, { bg: est.bg, tol: opt.tol, grayTol: opt.grayTol, chroma: opt.chroma });
  }
  if (opt.keyAll && !opt.cellBg) {
    const bgLuma = 0.299 * est.bg[0] + 0.587 * est.bg[1] + 0.114 * est.bg[2];
    for (let i = 0; i < isBgAll.length; i++) {
      if (isBgAll[i]) continue;
      const q = i * 4;
      const r = sheet.data[q];
      const g = sheet.data[q + 1];
      const b = sheet.data[q + 2];
      let cand = Math.hypot(r - est.bg[0], g - est.bg[1], b - est.bg[2]) <= opt.tol;
      if (!cand && opt.grayTol > 0) {
        const c = Math.max(r, g, b) - Math.min(r, g, b);
        if (c <= opt.chroma && Math.abs(0.299 * r + 0.587 * g + 0.114 * b - bgLuma) <= opt.grayTol) cand = true;
      }
      if (cand) isBgAll[i] = 1;
    }
  }
  const found = findComponents(sheet, isBgAll, {
    minArea: opt.minArea,
    mergeGap: opt.cells ? 0 : opt.mergeGap,
    mergeMaxRatio: opt.cells ? 0 : opt.mergeRatio,
    withLabels: true,
  });
  const label = found.label;
  // --min-thick：丢掉「细条」连通域——AI 常在格子之间画 1–7 像素的浅灰分隔线，
  // 它会混进所在格子的物件里、把包围盒撑大，还会在成品上留下一道灰线。
  let comps = found.comps;
  if (opt.minThick > 0) {
    const before = comps.length;
    comps = comps.filter((c) => Math.min(c.maxX - c.minX + 1, c.maxY - c.minY + 1) >= opt.minThick);
    if (comps.length !== before) console.log(`细条过滤：丢掉 ${before - comps.length} 个（最窄边 < ${opt.minThick}px）`);
  }

  let groups;
  if (opt.cells) {
    // 按质心归格：同一格里的所有连通域合成一件
    const byCell = new Map();
    spec.items.forEach((it, idx) => byCell.set(it.cell ?? idx, idx));
    groups = spec.items.map(() => []);
    // cellRegion: [y0, y1]（格子高度的百分比）——只取用质心落在该区间内的连通域，用于排除 AI 画在格子底部的文字标签
    // 每格可单独指定 cellRegion（items[].cellRegion 覆盖 spec.cellRegion）——同一张图里上下两行的标签位置不同
    const regionByCell = new Map();
    spec.items.forEach((it, idx) => {
      const r = it.cellRegion ?? spec.cellRegion ?? null;
      if (r) regionByCell.set(it.cell ?? idx, r);
    });
    for (const c of comps) {
      const cx = (c.minX + c.maxX) / 2;
      const cy = (c.minY + c.maxY) / 2;
      const cellTop = Math.floor(cy / cellH) * cellH;
      const topRel = (c.minY - cellTop) / cellH;
      const botRel = (c.maxY - cellTop) / cellH;
      const cellIdx = Math.floor(cy / cellH) * cols + Math.floor(cx / cellW);
      const region = regionByCell.get(cellIdx) ?? null;
      // 与 cellRegion 按包围盒判交集（不是按质心）：跨在格子边界上的文字笔画也能被排除
      const keep = !region || (topRel <= region[1] && botRel >= region[0]);
      if (opt.dumpComps) {
        console.log(
          `  comp ${c.maxX - c.minX + 1}×${c.maxY - c.minY + 1} @(${c.minX},${c.minY}) area=${c.area}` +
            ` → 格 ${cellIdx} 相对 y ${topRel.toFixed(2)}–${botRel.toFixed(2)} ${keep ? '保留' : '丢弃'}`,
        );
      }
      if (!keep) continue;
      const idx = byCell.get(cellIdx);
      if (idx !== undefined) groups[idx].push(c);
    }
    const empty = groups.findIndex((g) => !g.length);
    if (empty >= 0) {
      console.error(`✗ ${spec.items[empty].id}: 第 ${spec.items[empty].cell ?? empty} 格没有检出物件`);
      process.exit(1);
    }
    console.log(`按格归组：${comps.length} 个连通域 → ${groups.length} 件（每件 ${groups.map((g) => g.length).join('/')} 块）`);
  } else {
    console.log(`连通域模式：检出 ${comps.length} 个物件（期望 ${spec.items.length}）`);
    comps.forEach((c, i) =>
      console.log(`  [${i}] ${c.maxX - c.minX + 1}×${c.maxY - c.minY + 1} @(${c.minX},${c.minY}) area=${c.area}`),
    );
    const need = spec.items.map((it, i) => it.comp ?? i);
    const bad = need.filter((n) => n >= comps.length);
    if (bad.length) {
      console.error('✗ spec.items 指向了不存在的连通域：调 --min-area / --merge-gap / --merge-ratio，或改 spec.items 顺序');
      process.exit(1);
    }
    if (comps.length !== spec.items.length) {
      console.warn(`! 检出 ${comps.length} 个物件，spec.items 只取 ${spec.items.length} 个（按 comp / 顺序）`);
    }
    groups = spec.items.map((item, idx) => [comps[item.comp ?? idx]]);
  }

  const maskedData = applyMask(sheet, isBgAll, { bg: est.bg, tol: opt.tol, soft: opt.soft, erode: opt.erode });
  cells = groups.map((group) => {
    const minX = Math.min(...group.map((c) => c.minX));
    const minY = Math.min(...group.map((c) => c.minY));
    const maxX = Math.max(...group.map((c) => c.maxX));
    const maxY = Math.max(...group.map((c) => c.maxY));
    const parts = new Set(group.flatMap((c) => c.parts));
    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    const crop = cropRegion(maskedData, sheet.width, sheet.height, { minX, minY, maxX, maxY }, 0);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const lb = label[(minY + y) * sheet.width + (minX + x)];
        if (lb >= 0 && !parts.has(lb)) crop.data[(y * cw + x) * 4 + 3] = 0;
      }
    }
    return crop;
  });
}

let failed = false;
for (const [itemIdx, item] of spec.items.entries()) {
  const tierName = item.tier || 'deco';
  const tier = assetSpec.tiers[tierName];
  if (!tier) {
    console.error(`✗ ${item.id}: 未知 tier "${tierName}"`);
    failed = true;
    continue;
  }
  const tw = Array.isArray(item.size) ? item.size[0] : item.size;
  const th = Array.isArray(item.size) ? item.size[1] : item.size;
  if (!tier.sizes.some(([w, h]) => w === tw && h === th)) {
    console.warn(`! ${item.id}: 尺寸 ${tw}×${th} 不在 ${tierName} 允许列表内`);
  }
  const c = item.cell % cols;
  const r = Math.floor(item.cell / cols);
  if (!cells && r >= rows) {
    console.error(`✗ ${item.id}: cell ${item.cell} 超出网格 ${cols}×${rows}`);
    failed = true;
    continue;
  }
  const cellBox = {
    minX: c * cellW,
    minY: r * cellH,
    maxX: (c + 1) * cellW - 1,
    maxY: (r + 1) * cellH - 1,
  };
  if (cells) {
    var cell = cells[itemIdx];
  } else {
    var cell = cropRegion(sheet.data, sheet.width, sheet.height, cellBox, 0);
  }
  const isBg = cells ? null : floodBackground(cell, { bg: est.bg, tol: opt.tol, grayTol: opt.grayTol, chroma: opt.chroma });
  if (opt.keyAll && !cells) {
    const bgLuma = 0.299 * est.bg[0] + 0.587 * est.bg[1] + 0.114 * est.bg[2];
    for (let i = 0; i < isBg.length; i++) {
      if (isBg[i]) continue;
      const q = i * 4;
      const r = cell.data[q];
      const g = cell.data[q + 1];
      const b = cell.data[q + 2];
      let cand = Math.hypot(r - est.bg[0], g - est.bg[1], b - est.bg[2]) <= opt.tol;
      if (!cand && opt.grayTol > 0) {
        const c = Math.max(r, g, b) - Math.min(r, g, b);
        if (c <= opt.chroma && Math.abs(0.299 * r + 0.587 * g + 0.114 * b - bgLuma) <= opt.grayTol) cand = true;
      }
      if (cand) isBg[i] = 1;
    }
  }
  if (!cells) cell = { ...cell, data: applyMask(cell, isBg, { bg: est.bg, tol: opt.tol, soft: opt.soft, erode: opt.erode }) };
  const box = alphaBBox(cell);
  if (!box) {
    console.error(`✗ ${item.id}: 第 ${item.cell} 格抠图后为空（物件可能与底色过近，或该格是空的）`);
    failed = true;
    continue;
  }
  const align = tier.anchor === 'ui' ? 'center' : 'bottom';
  const result = scaleAlign(cell, box, { w: tw, h: th, align, pad: 1 });

  // inner 只对空心 HUD 组件有意义；图标 / 装饰里的镂空（圆环中心等）不写进清单，避免误导
  const inner = tierName === 'hud' || tierName === 'ui' ? measureInner(result) : null;
  const outDir = path.join(opt.out, tierName, item.id);
  fs.mkdirSync(outDir, { recursive: true });
  const file = `${tier.prefix}_${item.id}.png`;
  fs.writeFileSync(path.join(outDir, file), encodePng(result));

  const manifest = {
    id: item.id,
    tier: tierName,
    ...(opt.stage ? { stage: opt.stage } : {}),
    anchor: assetSpec.anchors[tier.anchor],
    size: [tw, th],
    ...(inner ? { inner } : {}),
    palette: 'default',
    ...(item.label ? { label: item.label } : {}),
    source: {
      method: 'ai+manual',
      model: opt.model,
      draft: opt.in,
      date: opt.date,
      note: `由多物件精灵图网格切分生成（第 ${item.cell} 格，${cols}×${rows}）`,
    },
    file,
  };
  fs.writeFileSync(path.join(outDir, `${item.id}.manifest.json`), JSON.stringify(manifest, null, 2) + '\n');
  const nw = box.maxX - box.minX + 1;
  const nh = box.maxY - box.minY + 1;
  console.log(
    `  ✓ ${file}  ${tw}×${th}  （自然 ${nw}×${nh}，比例 ${(nw / nh).toFixed(2)}:1）  ${item.label || ''}${inner ? `  镂空 ${inner[2]}×${inner[3]} @(${inner[0]},${inner[1]})` : ''}`,
  );
}

console.log(failed ? '\n有失败项' : '\n下一步: npm run art:check');
process.exit(failed ? 1 : 0);
