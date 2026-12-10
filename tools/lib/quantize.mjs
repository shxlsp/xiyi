// 色板量化（median cut）：把真彩图压成 ≤N 色的索引色 PNG。
// 用途：战场底图 / 水面贴图这类大面积图，真彩 PNG 压不动（750×800 要 1.5MB），
// 量化成 256 色后体积降到 1/3 以下，且手绘水彩本身色阶有限，观感几乎无损。
// 注意：不要用于精灵——索引色没有 alpha 通道，透明底会丢。

/** 统计 15bit 直方图（每通道 5bit），返回 { keys, counts } */
export function histogram(rgba, width, height) {
  const counts = new Uint32Array(32768);
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    if (rgba[p + 3] < 8) continue;
    const key = ((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3);
    counts[key]++;
  }
  const keys = [];
  const cnts = [];
  for (let k = 0; k < 32768; k++) {
    if (counts[k]) {
      keys.push(k);
      cnts.push(counts[k]);
    }
  }
  return { keys, counts: cnts };
}

const ch = (key, shift) => (key >> shift) & 31;

function boxRange(entries) {
  let rmin = 31;
  let rmax = 0;
  let gmin = 31;
  let gmax = 0;
  let bmin = 31;
  let bmax = 0;
  let count = 0;
  for (const e of entries) {
    const r = ch(e.key, 10);
    const g = ch(e.key, 5);
    const b = ch(e.key, 0);
    if (r < rmin) rmin = r;
    if (r > rmax) rmax = r;
    if (g < gmin) gmin = g;
    if (g > gmax) gmax = g;
    if (b < bmin) bmin = b;
    if (b > bmax) bmax = b;
    count += e.count;
  }
  const rr = rmax - rmin;
  const gr = gmax - gmin;
  const br = bmax - bmin;
  const longest = rr >= gr && rr >= br ? 10 : gr >= br ? 5 : 0;
  return { range: Math.max(rr, gr, br), longest, count };
}

/** median cut 生成色板，返回 [[r,g,b], ...]（0–255） */
export function buildPalette(hist, maxColors) {
  const entries = hist.keys.map((key, i) => ({ key, count: hist.counts[i] }));
  const boxes = [entries];

  while (boxes.length < maxColors) {
    let bestIndex = -1;
    let bestScore = 0;
    let bestStats = null;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].length < 2) continue;
      const st = boxRange(boxes[i]);
      const score = st.range * Math.sqrt(st.count);
      if (st.range > 0 && score > bestScore) {
        bestScore = score;
        bestIndex = i;
        bestStats = st;
      }
    }
    if (bestIndex < 0) break;

    const box = boxes[bestIndex];
    const shift = bestStats.longest;
    box.sort((a, b) => ch(a.key, shift) - ch(b.key, shift));
    // 按像素数加权的中位数切分
    const half = bestStats.count / 2;
    let acc = 0;
    let cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].count;
      if (acc >= half) {
        cut = i + 1;
        break;
      }
      cut = i + 1;
    }
    boxes.splice(bestIndex, 1, box.slice(0, cut), box.slice(cut));
  }

  return boxes.map((box) => {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (const e of box) {
      r += ch(e.key, 10) * e.count;
      g += ch(e.key, 5) * e.count;
      b += ch(e.key, 0) * e.count;
      n += e.count;
    }
    // 5bit → 8bit：左移 3 位并补上低位，避免整体偏暗
    return [((r / n) * 8 + 4) | 0, ((g / n) * 8 + 4) | 0, ((b / n) * 8 + 4) | 0].map((v) => Math.max(0, Math.min(255, v)));
  });
}

/** 量化整图：返回 { palette, indices }（indices 为每像素的色板下标） */
export function quantize(rgba, width, height, maxColors = 256) {
  const hist = histogram(rgba, width, height);
  const palette = buildPalette(hist, maxColors);

  // 15bit 桶 → 最近色板下标
  const lut = new Uint8Array(32768);
  for (let key = 0; key < 32768; key++) {
    const r = (key >> 10) & 31;
    const g = (key >> 5) & 31;
    const b = key & 31;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const dr = r * 8 - palette[i][0];
      const dg = g * 8 - palette[i][1];
      const db = b * 8 - palette[i][2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    lut[key] = best;
  }

  const indices = new Uint8Array(width * height);
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const key = ((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3);
    indices[i] = lut[key];
  }

  return { palette, indices };
}
