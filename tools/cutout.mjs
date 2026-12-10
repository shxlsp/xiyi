#!/usr/bin/env node
// 纯色背景抠图：npm run art:cutout -- --in <png> --out <png> [--tol 36] [--soft 20] [--erode 0] [--crop] [--pad 2]
// 做法：从四条边向内泛洪填充与背景色相近的像素 → 保留最大连通主体 → 边缘按色差做软化 → 输出带 alpha 的 PNG。
// 适用：AI 生成的"纯色背景设定图"。毛发 / 羽翼 / 半透明水花这类软边主体请用 AI 抠图工具，本脚本不适用。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng, hexToRgb, rgbToHex } from './png.mjs';

function parseArgs(argv) {
  const opt = { tol: 36, soft: 20, erode: 0, crop: false, pad: 2, keepLargest: true, chroma: 18, grayTol: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in') opt.in = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--tol') opt.tol = +argv[++i];
    else if (a === '--soft') opt.soft = +argv[++i];
    else if (a === '--erode') opt.erode = +argv[++i];
    else if (a === '--pad') opt.pad = +argv[++i];
    else if (a === '--chroma') opt.chroma = +argv[++i];
    else if (a === '--gray-tol') opt.grayTol = +argv[++i];
    else if (a === '--bg') opt.bg = argv[++i];
    else if (a === '--crop') opt.crop = true;
    else if (a === '--keep-all') opt.keepLargest = false;
    else if (a === '--help' || a === '-h') {
      console.log(
        '用法: node tools/cutout.mjs --in <in.png> --out <out.png> [--tol 36] [--soft 20] [--erode 0] [--crop] [--pad 2] [--bg #E6E6E6] [--gray-tol 60 --chroma 18] [--keep-all]',
      );
      process.exit(0);
    }
  }
  if (!opt.in || !opt.out) {
    console.error('缺少 --in 或 --out');
    process.exit(2);
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const img = decodePng(fs.readFileSync(opt.in));
const { width, height, data } = img;
const total = width * height;
const lumaOf = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// 1) 估计背景色：取四条边的中位数
let bg;
if (opt.bg) {
  bg = hexToRgb(opt.bg);
} else {
  const rs = [];
  const gs = [];
  const bs = [];
  const push = (x, y) => {
    const p = (y * width + x) * 4;
    rs.push(data[p]);
    gs.push(data[p + 1]);
    bs.push(data[p + 2]);
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    push(0, y);
    push(width - 1, y);
  }
  const median = (arr) => {
    arr.sort((a, b) => a - b);
    return arr[Math.floor(arr.length / 2)];
  };
  bg = [median(rs), median(gs), median(bs)];
}

// 背景平整度：边缘像素与背景色的平均偏差（越大说明背景越不平，容差可能需要调高）
let devSum = 0;
let devCount = 0;
for (let x = 0; x < width; x += 2) {
  for (const y of [0, height - 1]) {
    const p = (y * width + x) * 4;
    devSum += Math.hypot(data[p] - bg[0], data[p + 1] - bg[1], data[p + 2] - bg[2]);
    devCount++;
  }
}
const borderDev = devSum / Math.max(1, devCount);

const dist = (p) => Math.hypot(data[p] - bg[0], data[p + 1] - bg[1], data[p + 2] - bg[2]);

// 背景候选判定：与背景色距离 ≤ tol，或（可选）低饱和且亮度接近背景的灰阶像素（地面阴影 / 纸纹）
// 只在泛洪填充中使用，因此被主体轮廓包住的同色像素（如甲壳上的灰白藤壶）不会被误删。
const bgLuma = lumaOf(bg[0], bg[1], bg[2]);
const isCandidate = (p) => {
  if (dist(p) <= opt.tol) return true;
  if (opt.grayTol > 0) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma <= opt.chroma && Math.abs(lumaOf(r, g, b) - bgLuma) <= opt.grayTol) return true;
  }
  return false;
};

// 2) 泛洪填充背景
const isBg = new Uint8Array(total);
const stack = [];
const trySeed = (x, y) => {
  const i = y * width + x;
  if (isBg[i]) return;
  if (isCandidate(i * 4)) {
    isBg[i] = 1;
    stack.push(i);
  }
};
for (let x = 0; x < width; x++) {
  trySeed(x, 0);
  trySeed(x, height - 1);
}
for (let y = 0; y < height; y++) {
  trySeed(0, y);
  trySeed(width - 1, y);
}
while (stack.length) {
  const i = stack.pop();
  const x = i % width;
  const y = (i - x) / width;
  const visit = (nx, ny) => {
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
    const ni = ny * width + nx;
    if (isBg[ni]) return;
    if (isCandidate(ni * 4)) {
      isBg[ni] = 1;
      stack.push(ni);
    }
  };
  visit(x + 1, y);
  visit(x - 1, y);
  visit(x, y + 1);
  visit(x, y - 1);
}

// 3) 只保留最大连通主体（去掉漂浮的水珠 / 碎屑）
if (opt.keepLargest) {
  const label = new Int32Array(total).fill(-1);
  let bestLabel = -1;
  let bestSize = 0;
  let current = 0;
  for (let start = 0; start < total; start++) {
    if (isBg[start] || label[start] !== -1) continue;
    const id = current++;
    let size = 0;
    const st = [start];
    label[start] = id;
    while (st.length) {
      const i = st.pop();
      size++;
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const ni = ny * width + nx;
          if (isBg[ni] || label[ni] !== -1) continue;
          label[ni] = id;
          st.push(ni);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      bestLabel = id;
    }
  }
  for (let i = 0; i < total; i++) {
    if (!isBg[i] && label[i] !== bestLabel) isBg[i] = 1;
  }
}

// 4) 腐蚀（去掉背景色残留的白边 / 灰边）
for (let pass = 0; pass < opt.erode; pass++) {
  const toRemove = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (isBg[i]) continue;
      const touchesBg =
        (x > 0 && isBg[i - 1]) ||
        (x < width - 1 && isBg[i + 1]) ||
        (y > 0 && isBg[i - width]) ||
        (y < height - 1 && isBg[i + width]);
      if (touchesBg) toRemove.push(i);
    }
  }
  for (const i of toRemove) isBg[i] = 1;
}

// 5) 软边：与背景相邻的前景像素按色差给部分 alpha
const out = new Uint8Array(data);
let bbox = { minX: width, minY: height, maxX: -1, maxY: -1 };
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = y * width + x;
    const p = i * 4;
    if (isBg[i]) {
      out[p + 3] = 0;
      continue;
    }
    let nearBg = false;
    for (let dy = -1; dy <= 1 && !nearBg; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (isBg[ny * width + nx]) {
          nearBg = true;
          break;
        }
      }
    }
    if (nearBg && opt.soft > 0) {
      const d = dist(p);
      const a = Math.max(0, Math.min(1, (d - opt.tol) / opt.soft));
      out[p + 3] = Math.round(a * 255);
    } else {
      out[p + 3] = 255;
    }
    if (out[p + 3] > 0) {
      if (x < bbox.minX) bbox.minX = x;
      if (y < bbox.minY) bbox.minY = y;
      if (x > bbox.maxX) bbox.maxX = x;
      if (y > bbox.maxY) bbox.maxY = y;
    }
  }
}

let result = { width, height, data: out };
if (opt.crop && bbox.maxX >= 0) {
  const pad = opt.pad;
  const x0 = Math.max(0, bbox.minX - pad);
  const y0 = Math.max(0, bbox.minY - pad);
  const x1 = Math.min(width - 1, bbox.maxX + pad);
  const y1 = Math.min(height - 1, bbox.maxY + pad);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const cropped = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    cropped.set(out.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x0 + w) * 4), y * w * 4);
  }
  result = { width: w, height: h, data: cropped };
}

fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
fs.writeFileSync(opt.out, encodePng(result));

let transparent = 0;
for (let i = 0; i < result.width * result.height; i++) if (result.data[i * 4 + 3] === 0) transparent++;

console.log(`背景色估计: ${rgbToHex(bg[0], bg[1], bg[2])}  边缘平整度(平均偏差): ${borderDev.toFixed(1)}`);
console.log(`容差 tol=${opt.tol}  软边 soft=${opt.soft}  腐蚀 erode=${opt.erode}  保留最大主体=${opt.keepLargest}  灰阶阴影 grayTol=${opt.grayTol}（chroma≤${opt.chroma}）`);
console.log(`主体包围盒: ${bbox.maxX - bbox.minX + 1}×${bbox.maxY - bbox.minY + 1} @ (${bbox.minX},${bbox.minY})`);
console.log(`输出: ${opt.out}  ${result.width}×${result.height}  透明像素 ${((transparent / (result.width * result.height)) * 100).toFixed(1)}%`);
