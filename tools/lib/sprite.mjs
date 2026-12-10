// 精灵图处理的共享函数：背景估计 / 泛洪抠图 / 连通域切分 / 规格化缩放对齐。
// 供 tools/cutout.mjs、tools/resize.mjs、tools/slice.mjs 复用，避免各脚本各写一套。
import { decodePng, encodePng } from '../png.mjs';

const lumaOf = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/** 估计背景色（四条边的中位数）与边缘平整度 */
export function estimateBackground(img) {
  const { width, height, data } = img;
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
  const bg = [median(rs), median(gs), median(bs)];

  let devSum = 0;
  let devCount = 0;
  for (let x = 0; x < width; x += 2) {
    for (const y of [0, height - 1]) {
      const p = (y * width + x) * 4;
      devSum += Math.hypot(data[p] - bg[0], data[p + 1] - bg[1], data[p + 2] - bg[2]);
      devCount++;
    }
  }
  return { bg, borderDev: devSum / Math.max(1, devCount) };
}

/**
 * 从四条边向内泛洪填充背景。
 * grayTol > 0 时，额外把「低饱和且亮度接近背景」的像素（地面阴影 / 纸纹）也算作背景候选；
 * 因为只在泛洪中使用，被主体轮廓包住的同色像素不会被误删。
 * @returns {Uint8Array} isBg，1 = 背景
 */
export function floodBackground(img, { bg, tol, grayTol = 0, chroma = 18 }) {
  const { width, height, data } = img;
  const total = width * height;
  const bgLuma = lumaOf(bg[0], bg[1], bg[2]);
  const isCandidate = (p) => {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    if (Math.hypot(r - bg[0], g - bg[1], b - bg[2]) <= tol) return true;
    if (grayTol > 0) {
      const c = Math.max(r, g, b) - Math.min(r, g, b);
      if (c <= chroma && Math.abs(lumaOf(r, g, b) - bgLuma) <= grayTol) return true;
    }
    return false;
  };

  const isBg = new Uint8Array(total);
  const stack = [];
  const seed = (x, y) => {
    const i = y * width + x;
    if (isBg[i]) return;
    if (isCandidate(i * 4)) {
      isBg[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < width; x++) {
    seed(x, 0);
    seed(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    seed(0, y);
    seed(width - 1, y);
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
  return isBg;
}

/** 把 isBg 转成带 alpha 的 RGBA（背景 alpha=0，边缘按色差软化） */
export function applyMask(img, isBg, { bg, tol, soft = 0, erode = 0 }) {
  const { width, height, data } = img;
  const mask = isBg;

  for (let pass = 0; pass < erode; pass++) {
    const toRemove = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (mask[i]) continue;
        const touches =
          (x > 0 && mask[i - 1]) ||
          (x < width - 1 && mask[i + 1]) ||
          (y > 0 && mask[i - width]) ||
          (y < height - 1 && mask[i + width]);
        if (touches) toRemove.push(i);
      }
    }
    for (const i of toRemove) mask[i] = 1;
  }

  const out = new Uint8Array(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = i * 4;
      if (mask[i]) {
        out[p + 3] = 0;
        continue;
      }
      let nearBg = false;
      for (let dy = -1; dy <= 1 && !nearBg; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (mask[ny * width + nx]) {
            nearBg = true;
            break;
          }
        }
      }
      if (nearBg && soft > 0) {
        const d = Math.hypot(data[p] - bg[0], data[p + 1] - bg[1], data[p + 2] - bg[2]);
        out[p + 3] = Math.round(Math.max(0, Math.min(1, (d - tol) / soft)) * 255);
      } else {
        out[p + 3] = 255;
      }
    }
  }
  return out;
}

/** alpha > 0 的包围盒；全透明返回 null */export function alphaBBox(img) {
  const { width, height, data } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

/**
 * 找出所有前景连通域，按「先上后下、先左后右」的行优先顺序返回。
 * - minArea：小于该面积的连通域直接丢弃（碎屑 / 水珠）
 * - mergeGap：小连通域（面积 ≤ mergeMaxRatio × 目标面积）若包围盒间距 ≤ mergeGap，则并入目标
 *   （处理飘在角色旁边的羽毛、掉落物等属于同一姿势的部件）
 */
export function findComponents(
  img,
  isBg,
  { minArea = 0, mergeGap = 0, mergeMaxRatio = 0.2, withLabels = false } = {},
) {
  const { width, height } = img;
  const total = width * height;
  const label = new Int32Array(total).fill(-1);
  const comps = [];
  let current = 0;

  for (let start = 0; start < total; start++) {
    if (isBg[start] || label[start] !== -1) continue;
    const id = current++;
    let area = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    const st = [start];
    label[start] = id;
    while (st.length) {
      const i = st.pop();
      const x = i % width;
      const y = (i - x) / width;
      area++;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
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
    if (area >= minArea) comps.push({ minX, minY, maxX, maxY, area, parts: [id] });
  }

  if (mergeGap > 0) {
    let merged = true;
    while (merged) {
      merged = false;
      comps.sort((a, b) => b.area - a.area);
      outer: for (let i = 0; i < comps.length; i++) {
        for (let j = i + 1; j < comps.length; j++) {
          const big = comps[i];
          const small = comps[j];
          if (small.area > big.area * mergeMaxRatio) continue;
          const gapX = Math.max(0, Math.max(big.minX - small.maxX, small.minX - big.maxX));
          const gapY = Math.max(0, Math.max(big.minY - small.maxY, small.minY - big.maxY));
          if (gapX <= mergeGap && gapY <= mergeGap) {
            big.minX = Math.min(big.minX, small.minX);
            big.minY = Math.min(big.minY, small.minY);
            big.maxX = Math.max(big.maxX, small.maxX);
            big.maxY = Math.max(big.maxY, small.maxY);
            big.area += small.area;
            big.parts.push(...small.parts);
            comps.splice(j, 1);
            merged = true;
            break outer;
          }
        }
      }
    }
  }

  // 行优先排序：按中心 y 聚成行，行内按 x
  const heights = comps.map((c) => c.maxY - c.minY + 1).sort((a, b) => a - b);
  const medianH = heights.length ? heights[Math.floor(heights.length / 2)] : 1;
  const byY = [...comps].sort((a, b) => (a.minY + a.maxY) / 2 - (b.minY + b.maxY) / 2);
  const rows = [];
  for (const c of byY) {
    const cy = (c.minY + c.maxY) / 2;
    const row = rows[rows.length - 1];
    if (!row || cy - row.anchorY > medianH * 0.6) rows.push({ anchorY: cy, items: [c] });
    else row.items.push(c);
  }
  for (const row of rows) row.items.sort((a, b) => a.minX - b.minX);
  const flat = rows.flatMap((row) => row.items);
  return withLabels ? { comps: flat, label } : flat;
}

/**
 * 把「横向粘连在一起」的多个姿势切开：在连通域内部找像素最少的列作为切点。
 * 典型场景：同一行的姿势被底部水花 / 地面阴影连成一片，自动检测只得到 1 个连通域。
 * - maxWidth：宽度超过该值的连通域才会尝试切分
 * - minPartRatio：切开后每部分至少占原宽度的比例（防止从边缘切）
 * - maxCutRatio：切点列的像素数若超过该列峰值的比例，视为切不开，保留原样
 * 返回的每个部分带 parts（原始连通域 id 列表）与 clipX（x 方向有效范围），
 * 裁剪时用 cropComponent 按像素归属取图，避免把邻居姿势的像素带进帧里。
 */
export function splitWideComponents(
  img,
  comps,
  label,
  { maxWidth, minPartRatio = 0.25, maxCutRatio = 0.08 } = {},
) {
  const { width } = img;
  const out = [];

  const measure = (part) => {
    const ids = new Set(part.parts);
    const [lo, hi] = part.clipX;
    let area = 0;
    let minX = width;
    let minY = img.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = part.minY; y <= part.maxY; y++) {
      for (let x = Math.max(lo, part.minX); x <= Math.min(hi, part.maxX); x++) {
        const id = label[y * width + x];
        if (id < 0 || !ids.has(id)) continue;
        area++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    part.area = area;
    if (maxX >= 0) {
      part.minX = minX;
      part.minY = minY;
      part.maxX = maxX;
      part.maxY = maxY;
    }
    return part;
  };

  for (const comp of comps) {
    const queue = [{ ...comp, clipX: [0, width - 1] }];
    while (queue.length) {
      const c = queue.shift();
      const w = c.maxX - c.minX + 1;
      if (w <= maxWidth) {
        out.push(c);
        continue;
      }
      const ids = new Set(c.parts);
      const counts = new Int32Array(w);
      for (let y = c.minY; y <= c.maxY; y++) {
        for (let x = c.minX; x <= c.maxX; x++) {
          const id = label[y * width + x];
          if (id >= 0 && ids.has(id)) counts[x - c.minX]++;
        }
      }
      let peak = 0;
      for (const v of counts) if (v > peak) peak = v;
      const lo = Math.floor(w * minPartRatio);
      const hi = Math.ceil(w * (1 - minPartRatio));
      let best = -1;
      let bestCount = Infinity;
      for (let i = lo; i < hi; i++) {
        if (counts[i] < bestCount) {
          bestCount = counts[i];
          best = i;
        }
      }
      if (best < 0 || bestCount > peak * maxCutRatio) {
        out.push(c);
        continue;
      }
      const cutX = c.minX + best;
      const left = measure({
        minX: c.minX,
        minY: c.minY,
        maxX: cutX - 1,
        maxY: c.maxY,
        area: 0,
        parts: c.parts,
        clipX: [c.clipX[0], cutX - 1],
      });
      const right = measure({
        minX: cutX + 1,
        minY: c.minY,
        maxX: c.maxX,
        maxY: c.maxY,
        area: 0,
        parts: c.parts,
        clipX: [cutX + 1, c.clipX[1]],
      });
      if (left.area === 0 || right.area === 0) {
        out.push(c);
        continue;
      }
      queue.push(left, right);
    }
  }
  return out;
}

/** 按连通域归属裁剪：只保留属于该姿势（parts + clipX）的像素，其余置透明 */export function cropComponent(rgba, width, height, comp, label) {
  const w = comp.maxX - comp.minX + 1;
  const h = comp.maxY - comp.minY + 1;
  const out = new Uint8Array(w * h * 4);
  const ids = new Set(comp.parts);
  const [lo, hi] = comp.clipX || [0, width - 1];
  for (let y = comp.minY; y <= comp.maxY; y++) {
    for (let x = comp.minX; x <= comp.maxX; x++) {
      if (x < lo || x > hi) continue;
      const i = y * width + x;
      const id = label[i];
      if (id < 0 || !ids.has(id)) continue;
      const o = ((y - comp.minY) * w + (x - comp.minX)) * 4;
      out[o] = rgba[i * 4];
      out[o + 1] = rgba[i * 4 + 1];
      out[o + 2] = rgba[i * 4 + 2];
      out[o + 3] = rgba[i * 4 + 3];
    }
  }
  return { width: w, height: h, data: out };
}

/** 按包围盒裁剪（pad 为四周外扩像素，超出画布自动截断） */
export function cropRegion(rgba, width, height, bbox, pad = 0) {
  const x0 = Math.max(0, bbox.minX - pad);
  const y0 = Math.max(0, bbox.minY - pad);
  const x1 = Math.min(width - 1, bbox.maxX + pad);
  const y1 = Math.min(height - 1, bbox.maxY + pad);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const src = ((y0 + y) * width + x0) * 4;
    out.set(rgba.subarray(src, src + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

function sampleArea(img, sx0, sy0, sx1, sy1) {
  const { width, height, data } = img;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  let n = 0;
  const x0 = Math.max(0, Math.floor(sx0));
  const y0 = Math.max(0, Math.floor(sy0));
  const x1 = Math.min(width, Math.ceil(sx1));
  const y1 = Math.min(height, Math.ceil(sy1));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = (y * width + x) * 4;
      const al = data[p + 3] / 255;
      r += data[p] * al;
      g += data[p + 1] * al;
      b += data[p + 2] * al;
      a += al;
      n++;
    }
  }
  if (n === 0 || a === 0) return [0, 0, 0, 0];
  return [r / a, g / a, b / a, (a / n) * 255];
}

function sampleBilinear(img, fx, fy) {
  const { width, height, data } = img;
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(fy)));
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));
  const px = (x, y) => {
    const p = (y * width + x) * 4;
    return [data[p], data[p + 1], data[p + 2], data[p + 3]];
  };
  const c00 = px(x0, y0);
  const c10 = px(x1, y0);
  const c01 = px(x0, y1);
  const c11 = px(x1, y1);
  const mix = (i) => {
    const top = c00[i] * (1 - tx) + c10[i] * tx;
    const bottom = c01[i] * (1 - tx) + c11[i] * tx;
    return top * (1 - ty) + bottom * ty;
  };
  return [mix(0), mix(1), mix(2), mix(3)];
}

/**
 * 把 img 的 bbox 区域缩放并对齐到 w×h 画布。
 * - contain：完整放入；cover：填满后裁切
 * - align：bottom（精灵，脚底中心锚点）| center（特效 / 图标 / UI）
 * - 缩小用面积平均（按 alpha 加权），放大用双线性
 */
export function scaleAlign(img, bbox, { w, h, fit = 'contain', align = 'bottom', pad = 1, fixedScale = null }) {
  const sw = bbox.maxX - bbox.minX + 1;
  const sh = bbox.maxY - bbox.minY + 1;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const scale = fixedScale ?? (fit === 'cover' ? Math.max(innerW / sw, innerH / sh) : Math.min(innerW / sw, innerH / sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  const downscale = scale < 1;

  const scaled = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const c = downscale
        ? sampleArea(img, bbox.minX + (x * sw) / dw, bbox.minY + (y * sh) / dh, bbox.minX + ((x + 1) * sw) / dw, bbox.minY + ((y + 1) * sh) / dh)
        : sampleBilinear(img, bbox.minX + ((x + 0.5) * sw) / dw - 0.5, bbox.minY + ((y + 0.5) * sh) / dh - 0.5);
      const p = (y * dw + x) * 4;
      scaled[p] = Math.round(c[0]);
      scaled[p + 1] = Math.round(c[1]);
      scaled[p + 2] = Math.round(c[2]);
      scaled[p + 3] = Math.round(c[3]);
    }
  }

  const out = new Uint8Array(w * h * 4);
  const offsetX = Math.round((w - dw) / 2);
  const offsetY = align === 'bottom' ? h - pad - dh : Math.round((h - dh) / 2);
  for (let y = 0; y < dh; y++) {
    const ty = y + offsetY;
    if (ty < 0 || ty >= h) continue;
    for (let x = 0; x < dw; x++) {
      const tx = x + offsetX;
      if (tx < 0 || tx >= w) continue;
      const s = (y * dw + x) * 4;
      const d = (ty * w + tx) * 4;
      out[d] = scaled[s];
      out[d + 1] = scaled[s + 1];
      out[d + 2] = scaled[s + 2];
      out[d + 3] = scaled[s + 3];
    }
  }
  return { width: w, height: h, data: out, scaled: [dw, dh], scale, offset: [offsetX, offsetY], downscale };
}

/**
 * 黑底转透明（加法混合特效专用）：
 * alpha = max(r,g,b)，颜色反除回去。这样在引擎里用「加法混合」时
 * 结果 = rgb × alpha = 原始黑底画面，渐变光晕不会损失；
 * 用普通 alpha 混合时也能得到干净的透明边缘。
 */
export function blackToAlpha(rgba) {
  const out = new Uint8Array(rgba.length);
  for (let p = 0; p < rgba.length; p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const m = Math.max(r, g, b);
    if (m === 0) {
      out[p + 3] = 0;
      continue;
    }
    out[p] = Math.round((r * 255) / m);
    out[p + 1] = Math.round((g * 255) / m);
    out[p + 2] = Math.round((b * 255) / m);
    out[p + 3] = m;
  }
  return out;
}

/**
 * 丢掉裁剪结果里与主体不连通的小碎块。
 * 场景：粘连切分只按 x 归属像素，邻居姿势越过切点的边缘残片会落在本帧里。
 * 判据：连通域面积 < 最大连通域 × maxRatio 即视为残片，置透明。
 */
export function dropSmallBlobs(img, { maxRatio = 0.02 } = {}) {
  const { width, height, data } = img;
  const total = width * height;
  const seen = new Uint8Array(total);
  const blobs = [];
  for (let start = 0; start < total; start++) {
    if (seen[start] || data[start * 4 + 3] === 0) continue;
    const pixels = [];
    const st = [start];
    seen[start] = 1;
    while (st.length) {
      const i = st.pop();
      pixels.push(i);
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const ni = ny * width + nx;
          if (seen[ni] || data[ni * 4 + 3] === 0) continue;
          seen[ni] = 1;
          st.push(ni);
        }
      }
    }
    blobs.push(pixels);
  }
  if (blobs.length <= 1) return { ...img, dropped: 0 };
  const largest = Math.max(...blobs.map((b) => b.length));
  let dropped = 0;
  for (const b of blobs) {
    if (b.length === largest || b.length >= largest * maxRatio) continue;
    for (const i of b) data[i * 4 + 3] = 0;
    dropped++;
  }
  return { ...img, dropped };
}

export { decodePng, encodePng };
