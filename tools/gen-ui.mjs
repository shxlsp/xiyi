#!/usr/bin/env node
// UI 组件批量绘制：按 GDD 15.2「UI 组件 85 个」清单 + 第六包图标 15 个，用色板程序化绘制（不依赖 AI 生图）。
// 为什么不用生图：按钮三态 / 进度条 / 页签这类组件要求像素级对齐与三态一致，AI 生图无法保证；
// 与遮罩（gen-mask）、水面贴图（gen-water）同一路线 —— 可复现、可进仓库、尺寸精确。
// 视觉语言沿用已冻结的风格：深色闭合描边 + 潮青 / 深海蓝 / 月白填充 + 金 / 暖橙点缀 + 轻微水彩噪点。
//
// 用法:
//   node tools/gen-ui.mjs                 # 全部 85 个
//   node tools/gen-ui.mjs --only uic_btn_main_normal,uic_bar_fill_hp
//   node tools/gen-ui.mjs --list          # 只列清单
//   node tools/gen-ui.mjs --out art/src/uic [--stage trial]
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from './png.mjs';

function parseArgs(argv) {
  const opt = { spec: 'art/spec/asset-spec.json', palette: 'art/spec/palette.json', out: 'art/src/uic', stage: 'trial', only: null, list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--spec') opt.spec = argv[++i];
    else if (a === '--palette') opt.palette = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--stage') opt.stage = argv[++i];
    else if (a === '--only') opt.only = argv[++i].split(',').filter(Boolean);
    else if (a === '--list') opt.list = true;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/gen-ui.mjs [--only id1,id2] [--list] [--out art/src/uic] [--stage trial]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const spec = JSON.parse(fs.readFileSync(opt.spec, 'utf8'));
const paletteDoc = JSON.parse(fs.readFileSync(opt.palette, 'utf8'));
const TIER = 'uic';

const hex = (h) => {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const C = {};
for (const c of paletteDoc.colors) C[c.id] = hex(c.hex);
for (const c of paletteDoc.auxiliary.colors) C[c.id] = hex(c.hex);
for (const c of paletteDoc.systemColors.colors) C[c.id] = hex(c.hex);
const Q = Object.fromEntries(Object.entries(paletteDoc.systemColors['品质色']).map(([k, v]) => [k, hex(v)]));

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const lighten = (c, t) => mix(c, [255, 255, 255], t);
const darken = (c, t) => mix(c, [0, 0, 0], t);

// ---------- 噪点（水彩质感） ----------
function hash2(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x, y, scale, seed) {
  const sx = x / scale;
  const sy = y / scale;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// ---------- 画布与绘制 ----------
const canvas = (w, h) => ({ width: w, height: h, data: new Uint8Array(w * h * 4) });

function blend(c, x, y, col, a) {
  if (a <= 0) return;
  const p = (y * c.width + x) * 4;
  const da = c.data[p + 3] / 255;
  const outA = a + da * (1 - a);
  if (outA <= 0) return;
  for (let k = 0; k < 3; k++) c.data[p + k] = Math.round((col[k] * a + c.data[p + k] * da * (1 - a)) / outA);
  c.data[p + 3] = Math.round(outA * 255);
}

/** 覆盖率：距离 d（负 = 内部）→ 0..1，1px 抗锯齿 */
const cov = (d) => Math.max(0, Math.min(1, 0.5 - d));

const sdRoundRect = (px, py, x, y, w, h, r) => {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const qx = Math.abs(px - cx) - (w / 2 - r);
  const qy = Math.abs(py - cy) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const sdCircle = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r;
const sdSegment = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
};

/** 填充形状：sd(x,y) 给距离，colorFn(x,y) 给颜色 */
function fillShape(c, sd, colorFn, alpha = 1) {
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const a = cov(sd(x, y)) * alpha;
      if (a <= 0) continue;
      blend(c, x, y, colorFn(x, y), a);
    }
  }
}
/** 沿形状边界描边（thickness 向内） */
function strokeShape(c, sd, thickness, color, alpha = 1) {
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const d = sd(x, y);
      const a = cov(Math.abs(d + thickness / 2) - thickness / 2) * alpha;
      if (a <= 0) continue;
      blend(c, x, y, typeof color === 'function' ? color(x, y) : color, a);
    }
  }
}
/** 挖空（把形状内部设为透明） */
function punch(c, sd) {
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const a = cov(sd(x, y));
      if (a <= 0) continue;
      const p = (y * c.width + x) * 4;
      c.data[p + 3] = Math.round(c.data[p + 3] * (1 - a));
    }
  }
}
function fillSegments(c, segs, thickness, color) {
  const sd = (x, y) => {
    let best = Infinity;
    for (const [ax, ay, bx, by] of segs) best = Math.min(best, sdSegment(x, y, ax, ay, bx, by));
    return best - thickness / 2;
  };
  fillShape(c, sd, () => color);
}
function fillPolygon(c, pts, color) {
  const inside = (x, y) => {
    let hit = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.max(0, Math.floor(Math.min(...xs)) - 1);
  const maxX = Math.min(c.width - 1, Math.ceil(Math.max(...xs)) + 1);
  const minY = Math.max(0, Math.floor(Math.min(...ys)) - 1);
  const maxY = Math.min(c.height - 1, Math.ceil(Math.max(...ys)) + 1);
  const SS = 4;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      let n = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          if (inside(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS)) n++;
        }
      }
      const a = n / (SS * SS);
      if (a > 0) blend(c, x, y, typeof color === 'function' ? color(x, y) : color, a);
    }
  }
}

// ---------- 通用部件 ----------
/** 水彩质感填充色：竖向渐变 + 低频噪点 */
function watercolor(fill, fill2, x, y, top, bottom, seed, amp = 12) {
  const t = Math.max(0, Math.min(1, (y - top) / Math.max(1, bottom - top)));
  const col = mix(fill, fill2, t);
  const n = vnoise(x, y, 16, seed) - 0.5;
  const n2 = vnoise(x, y, 5, seed + 7) - 0.5;
  return col.map((v) => Math.max(0, Math.min(255, Math.round(v + n * amp + n2 * amp * 0.4))));
}

/**
 * 圆角面板 / 按钮基座。
 * opts: fill, fill2, border, radius, pad, state(normal|down|disabled), seed, inner(镂空窗口), bevel
 */
function drawBox(w, h, opts) {
  const {
    fill,
    fill2 = darken(fill, 0.18),
    border = C.deepBlue,
    radius = Math.min(18, h / 2),
    pad = 2,
    state = 'normal',
    seed = 1,
    inner = null,
    bevel = true,
    accent = null,
  } = opts;
  const c = canvas(w, h);
  const off = state === 'down' ? 2 : 0;
  const sd = (x, y) => sdRoundRect(x, y, pad, pad + off, w - pad * 2, h - pad * 2 - off, radius);
  const body = (x, y) => {
    let col = watercolor(fill, fill2, x, y, pad, h - pad, seed);
    if (state === 'down') col = col.map((v) => Math.round(v * 0.84));
    if (state === 'disabled') col = mix(col, [150, 156, 162], 0.6);
    return col;
  };
  fillShape(c, sd, body);
  if (bevel && state !== 'down') {
    // 顶部高光 + 底部阴影（1px 内侧）
    const hi = (x, y) => lighten(fill, 0.35);
    const lo = (x, y) => darken(fill2, 0.3);
    strokeShape(c, (x, y) => sdRoundRect(x, y, pad + 2, pad + 2, w - (pad + 2) * 2, h - (pad + 2) * 2, Math.max(1, radius - 2)), 1, hi, 0.55);
    strokeShape(c, (x, y) => sdRoundRect(x, y, pad + 2, pad + 2, w - (pad + 2) * 2, h - (pad + 2) * 2, Math.max(1, radius - 2)) - 1, 1, lo, 0.35);
  }
  if (accent) strokeShape(c, (x, y) => sd(x, y) + 3, 2, accent, 0.9);
  strokeShape(c, sd, 2, state === 'disabled' ? mix(border, [150, 156, 162], 0.5) : border);
  if (inner) {
    const isd = (x, y) => sdRoundRect(x, y, inner.x, inner.y, inner.w, inner.h, inner.r ?? 8);
    punch(c, isd);
    strokeShape(c, isd, 2, inner.border ?? border);
  }
  return c;
}

const starPts = (cx, cy, R, r, n = 5, rot = -Math.PI / 2) => {
  const pts = [];
  for (let i = 0; i < n * 2; i++) {
    const rad = i % 2 === 0 ? R : r;
    const a = rot + (i * Math.PI) / n;
    pts.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
  }
  return pts;
};

// ---------- 85 个组件清单 ----------
const items = [];
/** inner: 镂空窗口 [x, y, w, h]（像素），写进清单供表现层排版 / 九宫格拉伸用 */
const add = (id, size, draw, note, inner = null) => items.push({ id, size, draw, note, inner });

// A. 按钮 3 态（12）
const btnStates = [
  ['normal', '普通'],
  ['down', '按下'],
  ['disabled', '禁用'],
];
for (const [st, label] of btnStates) {
  add(`uic_btn_main_${st}`, [240, 80], () =>
    drawBox(240, 80, { fill: C.tideCyan, fill2: darken(C.tideCyan, 0.22), border: C.deepBlue, radius: 20, state: st, seed: 11, accent: st === 'disabled' ? null : C.gold }),
  `主按钮·${label}`);
  add(`uic_btn_sub_${st}`, [180, 64], () =>
    drawBox(180, 64, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.1), border: C.tideCyan, radius: 16, state: st, seed: 12 }),
  `次按钮·${label}`);
  add(`uic_btn_small_${st}`, [120, 56], () =>
    drawBox(120, 56, { fill: C.moonWhite, fill2: darken(C.moonWhite, 0.12), border: C.deepBlue, radius: 14, state: st, seed: 13 }),
  `小按钮·${label}`);
  add(`uic_btn_icon_${st}`, [96, 96], () => {
    const c = canvas(96, 96);
    const sd = (x, y) => sdCircle(x, y, 48, 48 + (st === 'down' ? 2 : 0), 42);
    const body = (x, y) => {
      let col = watercolor(C.tideCyan, darken(C.tideCyan, 0.25), x, y, 8, 88, 14);
      if (st === 'down') col = col.map((v) => Math.round(v * 0.84));
      if (st === 'disabled') col = mix(col, [150, 156, 162], 0.6);
      return col;
    };
    fillShape(c, sd, body);
    strokeShape(c, (x, y) => sd(x, y) + 3, 2, st === 'disabled' ? null : C.gold, st === 'disabled' ? 0 : 0.9);
    strokeShape(c, sd, 2, C.deepBlue);
    return c;
  }, `圆形图标按钮·${label}`);
}

// B. 面板（5）
add('uic_panel_main', [640, 360], () =>
  drawBox(640, 360, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.08), border: C.tideCyan, radius: 18, seed: 21, accent: C.gold }),
'主面板底');
add('uic_panel_sub', [560, 320], () =>
  drawBox(560, 320, { fill: darken(C.deepBlue, 0.1), fill2: C.deepBlue, border: C.tideCyan, radius: 14, seed: 22 }),
'次面板底');
add('uic_panel_dialog', [480, 400], () =>
  drawBox(480, 400, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.12), border: C.gold, radius: 20, seed: 23, accent: C.tideCyan }),
'弹窗底');
add('uic_panel_list_item', [560, 96], () =>
  drawBox(560, 96, { fill: lighten(C.deepBlue, 0.06), fill2: C.deepBlue, border: C.tideCyan, radius: 10, seed: 24 }),
'列表项底');
add('uic_panel_toast', [480, 64], () =>
  drawBox(480, 64, { fill: C.eclipseBlack, fill2: lighten(C.eclipseBlack, 0.12), border: C.tideCyan, radius: 14, seed: 25 }),
'提示条底');

// C. 进度条（10）：底槽 5 + 填充 5
const bars = [
  ['hp', 'HP', C.dangerRed],
  ['exp', 'EXP', C.gold],
  ['tide', '潮位', C.tideCyan],
  ['boss', 'Boss', Q['史诗']],
  ['common', '通用', C.moonWhite],
];
for (const [key, label, col] of bars) {
  add(`uic_bar_track_${key}`, [480, 32], () =>
    drawBox(480, 32, { fill: C.eclipseBlack, fill2: lighten(C.eclipseBlack, 0.1), border: C.deepBlue, radius: 12, seed: 31, bevel: false }),
  `${label} 条底槽`);
  add(`uic_bar_fill_${key}`, [480, 32], () =>
    drawBox(480, 32, { fill: col, fill2: darken(col, 0.2), border: darken(col, 0.45), radius: 12, seed: 32, bevel: true }),
  `${label} 条填充`);
}

// D. 页签（4）
for (const [st, label] of btnStates) {
  add(`uic_tab_${st}`, [160, 56], () => {
    const on = st === 'normal';
    const c = drawBox(160, 56, {
      fill: on ? C.tideCyan : darken(C.deepBlue, 0.05),
      fill2: on ? darken(C.tideCyan, 0.2) : C.deepBlue,
      border: on ? C.gold : C.tideCyan,
      radius: 14,
      state: st === 'down' ? 'down' : st,
      seed: 41,
    });
    if (on) {
      // 底部金线表示选中
      for (let y = 46; y < 52; y++) for (let x = 10; x < 150; x++) blend(c, x, y, C.gold, 0.85);
    }
    return c;
  }, `页签·${label === '普通' ? '选中' : label}`);
}
add('uic_tab_bar', [560, 72], () =>
  drawBox(560, 72, { fill: C.eclipseBlack, fill2: lighten(C.eclipseBlack, 0.1), border: C.tideCyan, radius: 12, seed: 45 }),
'页签栏底');

// E. 卡牌框（6）：5 品质 + 觉醒
const cardQualities = [
  ['common', '普通', Q['普通']],
  ['fine', '精良', Q['精良']],
  ['rare', '稀有', Q['稀有']],
  ['epic', '史诗', Q['史诗']],
  ['legend', '传说', Q['传说']],
];
for (const [key, label, col] of cardQualities) {
  add(`uic_card_${key}`, [200, 280], () =>
    drawBox(200, 280, {
      fill: lighten(col, 0.12),
      fill2: darken(col, 0.28),
      border: darken(col, 0.5),
      radius: 16,
      seed: 51,
      accent: col,
      inner: { x: 14, y: 14, w: 172, h: 252, r: 10, border: darken(col, 0.5) },
    }),
  `技能卡牌框·${label}`, [14, 14, 172, 252]);
}
add('uic_card_awake', [200, 280], () => {
  const c = drawBox(200, 280, {
    fill: C.gold,
    fill2: darken(C.gold, 0.25),
    border: darken(C.gold, 0.55),
    radius: 16,
    seed: 52,
    accent: C.warmOrange,
    inner: { x: 14, y: 14, w: 172, h: 252, r: 10, border: darken(C.gold, 0.55) },
  });
  // 四角觉醒纹
  for (const [cx, cy] of [[14, 14], [186, 14], [14, 266], [186, 266]]) {
    fillShape(c, (x, y) => sdCircle(x, y, cx, cy, 7), () => C.warmOrange);
    fillShape(c, (x, y) => sdCircle(x, y, cx, cy, 3.5), () => C.moonWhite);
  }
  return c;
}, '技能卡牌框·觉醒', [14, 14, 172, 252]);

// F. 图标按钮底（6）
for (const [st, label] of btnStates) {
  add(`uic_iconbtn_square_${st}`, [96, 96], () =>
    drawBox(96, 96, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.1), border: C.tideCyan, radius: 14, state: st, seed: 61 }),
  `方形图标按钮·${label}`);
  add(`uic_iconbtn_small_${st}`, [64, 64], () =>
    drawBox(64, 64, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.1), border: C.tideCyan, radius: 12, state: st, seed: 62 }),
  `小图标按钮·${label}`);
}

// G. 列表（3）
add('uic_list_item_selected', [560, 96], () =>
  drawBox(560, 96, { fill: lighten(C.tideCyan, 0.1), fill2: darken(C.tideCyan, 0.15), border: C.gold, radius: 10, seed: 71 }),
'列表项·选中');
add('uic_list_header', [560, 64], () =>
  drawBox(560, 64, { fill: C.eclipseBlack, fill2: lighten(C.eclipseBlack, 0.1), border: C.tideCyan, radius: 8, seed: 72 }),
'列表分组标题');
add('uic_list_divider', [560, 8], () => {
  const c = canvas(560, 8);
  for (let y = 3; y < 5; y++) for (let x = 6; x < 554; x++) blend(c, x, y, C.tideCyan, 0.7);
  fillShape(c, (x, y) => Math.max(Math.abs(x - 280) + Math.abs(y - 4) - 4, -1), () => C.gold);
  return c;
}, '列表分隔线');

// H. 弹窗（4）
add('uic_dialog_title', [560, 64], () => {
  const c = drawBox(560, 64, { fill: C.tideCyan, fill2: darken(C.tideCyan, 0.25), border: C.gold, radius: 12, seed: 81 });
  fillShape(c, (x, y) => Math.max(Math.abs(x - 280) * 0.25 + Math.abs(y - 32) - 14, -1), () => C.gold);
  return c;
}, '弹窗标题栏');
for (const [st, label] of [['normal', '普通'], ['down', '按下']]) {
  add(`uic_dialog_close_${st}`, [64, 64], () => {
    const c = canvas(64, 64);
    const sd = (x, y) => sdCircle(x, y, 32, 32 + (st === 'down' ? 2 : 0), 28);
    fillShape(c, sd, (x, y) => {
      let col = watercolor(C.dangerRed, darken(C.dangerRed, 0.25), x, y, 6, 58, 82);
      if (st === 'down') col = col.map((v) => Math.round(v * 0.84));
      return col;
    });
    strokeShape(c, sd, 2, C.eclipseBlack);
    fillSegments(c, [[22, 22, 42, 42], [42, 22, 22, 42]], 5, C.moonWhite);
    return c;
  }, `弹窗关闭按钮·${label}`);
}
add('uic_dialog_footer', [480, 96], () =>
  drawBox(480, 96, { fill: darken(C.deepBlue, 0.12), fill2: C.deepBlue, border: C.tideCyan, radius: 12, seed: 84 }),
'弹窗底部按钮栏');

// I. 结算 / 奖励（7）
for (const [key, label, col] of [['common', '普通', Q['普通']], ['rare', '稀有', Q['稀有']], ['legend', '传说', Q['传说']]]) {
  add(`uic_reward_slot_${key}`, [128, 128], () =>
    drawBox(128, 128, {
      fill: lighten(col, 0.15),
      fill2: darken(col, 0.25),
      border: darken(col, 0.5),
      radius: 14,
      seed: 91,
      accent: col,
      inner: { x: 14, y: 14, w: 100, h: 100, r: 8, border: darken(col, 0.5) },
    }),
  `奖励格·${label}`, [14, 14, 100, 100]);
}
add('uic_result_panel', [640, 480], () => {
  const c = drawBox(640, 480, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.1), border: C.gold, radius: 22, seed: 92, accent: C.tideCyan });
  // 标题区 + 内容区
  const title = (x, y) => sdRoundRect(x, y, 24, 24, 592, 64, 10);
  fillShape(c, title, (x, y) => watercolor(C.tideCyan, darken(C.tideCyan, 0.25), x, y, 24, 88, 93));
  strokeShape(c, title, 2, C.gold);
  const body = (x, y) => sdRoundRect(x, y, 24, 104, 592, 352, 12);
  fillShape(c, body, (x, y) => watercolor(darken(C.deepBlue, 0.15), C.deepBlue, x, y, 104, 456, 94));
  strokeShape(c, body, 2, C.tideCyan);
  return c;
}, '结算面板');
for (const [key, label, filled] of [['on', '点亮', 1], ['off', '未点亮', 0], ['half', '半亮', 0.5]]) {
  add(`uic_star_${key}`, [64, 64], () => {
    const c = canvas(64, 64);
    const pts = starPts(32, 34, 26, 11);
    if (filled === 1) {
      fillPolygon(c, pts, (x, y) => watercolor(C.gold, darken(C.gold, 0.2), x, y, 8, 60, 95));
    } else if (filled === 0) {
      fillPolygon(c, pts, (x, y) => watercolor(darken(C.deepBlue, 0.1), C.deepBlue, x, y, 8, 60, 96));
    } else {
      fillPolygon(c, pts, (x, y) => watercolor(darken(C.deepBlue, 0.1), C.deepBlue, x, y, 8, 60, 96));
      // 左半边点亮
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 32; x++) {
          const p = (y * 64 + x) * 4;
          if (c.data[p + 3] > 0) {
            const col = watercolor(C.gold, darken(C.gold, 0.2), x, y, 8, 60, 95);
            c.data[p] = col[0];
            c.data[p + 1] = col[1];
            c.data[p + 2] = col[2];
          }
        }
      }
    }
    // 描边
    const outline = (x, y) => {
      let best = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % pts.length];
        best = Math.min(best, sdSegment(x, y, ax, ay, bx, by));
      }
      return best - 1.25;
    };
    strokeShape(c, outline, 2.5, filled ? darken(C.gold, 0.55) : C.deepBlue);
    return c;
  }, `结算星级·${label}`);
}

// J. 导航（3）
add('uic_nav_bar', [640, 80], () =>
  drawBox(640, 80, { fill: C.eclipseBlack, fill2: lighten(C.eclipseBlack, 0.12), border: C.tideCyan, radius: 16, seed: 101 }),
'底部导航栏');
for (const [key, label, on] of [['on', '选中', true], ['off', '未选', false]]) {
  add(`uic_nav_item_${key}`, [128, 72], () => {
    const c = drawBox(128, 72, {
      fill: on ? C.tideCyan : darken(C.deepBlue, 0.05),
      fill2: on ? darken(C.tideCyan, 0.22) : C.deepBlue,
      border: on ? C.gold : C.tideCyan,
      radius: 12,
      seed: 102,
    });
    if (on) for (let y = 6; y < 10; y++) for (let x = 24; x < 104; x++) blend(c, x, y, C.gold, 0.9);
    return c;
  }, `导航项·${label}`);
}

// K. 杂项（13）
const arrow = (dir) => {
  const c = canvas(32, 32);
  const pts = {
    left: [[26, 6], [8, 16], [26, 26]],
    right: [[6, 6], [24, 16], [6, 26]],
    up: [[6, 26], [16, 8], [26, 26]],
    down: [[6, 6], [16, 24], [26, 6]],
  }[dir];
  fillPolygon(c, pts, (x, y) => watercolor(C.moonWhite, darken(C.moonWhite, 0.15), x, y, 6, 26, 111));
  const outline = (x, y) => {
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      best = Math.min(best, sdSegment(x, y, ax, ay, bx, by));
    }
    return best - 1;
  };
  strokeShape(c, outline, 2, C.deepBlue);
  return c;
};
for (const [dir, label] of [['left', '左'], ['right', '右'], ['up', '上'], ['down', '下']]) {
  add(`uic_arrow_${dir}`, [32, 32], () => arrow(dir), `箭头·${label}`);
}
add('uic_check', [32, 32], () => {
  const c = canvas(32, 32);
  fillShape(c, (x, y) => sdCircle(x, y, 16, 16, 13), (x, y) => watercolor(C.toxicGreen, darken(C.toxicGreen, 0.2), x, y, 4, 28, 121));
  strokeShape(c, (x, y) => sdCircle(x, y, 16, 16, 13), 2, C.deepBlue);
  fillSegments(c, [[10, 16, 14, 21], [14, 21, 23, 10]], 3.5, C.moonWhite);
  return c;
}, '勾选');
add('uic_cross', [32, 32], () => {
  const c = canvas(32, 32);
  fillShape(c, (x, y) => sdCircle(x, y, 16, 16, 13), (x, y) => watercolor(C.dangerRed, darken(C.dangerRed, 0.2), x, y, 4, 28, 122));
  strokeShape(c, (x, y) => sdCircle(x, y, 16, 16, 13), 2, C.eclipseBlack);
  fillSegments(c, [[11, 11, 21, 21], [21, 11, 11, 21]], 3.5, C.moonWhite);
  return c;
}, '叉号');
add('uic_lock', [32, 32], () => {
  const c = canvas(32, 32);
  // 锁梁
  const shackle = (x, y) => Math.abs(sdCircle(x, y, 16, 13, 7)) - 2;
  fillShape(c, (x, y) => (y < 14 ? shackle(x, y) : Infinity), () => C.boneWhite);
  strokeShape(c, (x, y) => (y < 14 ? Math.abs(sdCircle(x, y, 16, 13, 7)) - 2 : Infinity), 1, C.deepBlue);
  // 锁体
  const body = (x, y) => sdRoundRect(x, y, 7, 14, 18, 14, 3);
  fillShape(c, body, (x, y) => watercolor(C.gold, darken(C.gold, 0.25), x, y, 14, 28, 123));
  strokeShape(c, body, 2, C.deepBlue);
  fillShape(c, (x, y) => sdCircle(x, y, 16, 20, 2.2), () => C.deepBlue);
  return c;
}, '锁');
add('uic_red_dot', [32, 32], () => {
  const c = canvas(32, 32);
  const sd = (x, y) => sdCircle(x, y, 16, 16, 11);
  fillShape(c, sd, (x, y) => watercolor(C.dangerRed, darken(C.dangerRed, 0.25), x, y, 5, 27, 124));
  strokeShape(c, sd, 2, C.moonWhite);
  return c;
}, '红点');
add('uic_new_badge', [64, 32], () => {
  const c = canvas(64, 32);
  const sd = (x, y) => sdRoundRect(x, y, 3, 3, 58, 26, 13);
  fillShape(c, sd, (x, y) => watercolor(C.warmOrange, darken(C.warmOrange, 0.2), x, y, 3, 29, 125));
  strokeShape(c, sd, 2, C.deepBlue);
  fillShape(c, (x, y) => sdCircle(x, y, 32, 16, 5), () => C.moonWhite);
  return c;
}, '新标记');
add('uic_divider_h', [320, 8], () => {
  const c = canvas(320, 8);
  for (let y = 3; y < 5; y++) for (let x = 4; x < 316; x++) blend(c, x, y, C.tideCyan, 0.7);
  fillShape(c, (x, y) => Math.max(Math.abs(x - 160) + Math.abs(y - 4) - 4, -1), () => C.gold);
  return c;
}, '横向分割线');
add('uic_currency_bar', [320, 64], () => {
  const c = drawBox(320, 64, { fill: C.eclipseBlack, fill2: lighten(C.eclipseBlack, 0.12), border: C.tideCyan, radius: 30, seed: 126 });
  const sd = (x, y) => sdCircle(x, y, 34, 32, 24);
  fillShape(c, sd, (x, y) => watercolor(C.gold, darken(C.gold, 0.25), x, y, 8, 56, 127));
  strokeShape(c, sd, 2, C.deepBlue);
  fillShape(c, (x, y) => sdCircle(x, y, 34, 32, 10), () => C.warmOrange);
  return c;
}, '货币栏底');
for (const [key, label, round] of [['round', '圆形', true], ['square', '方形', false]]) {
  add(`uic_avatar_frame_${key}`, [128, 128], () => {
    const c = canvas(128, 128);
    const outer = round ? (x, y) => sdCircle(x, y, 64, 64, 60) : (x, y) => sdRoundRect(x, y, 4, 4, 120, 120, 16);
    const inner = round ? (x, y) => sdCircle(x, y, 64, 64, 48) : (x, y) => sdRoundRect(x, y, 16, 16, 96, 96, 10);
    fillShape(c, outer, (x, y) => watercolor(C.tideCyan, darken(C.tideCyan, 0.25), x, y, 4, 124, 128));
    strokeShape(c, (x, y) => outer(x, y) + 4, 2, C.gold, 0.9);
    strokeShape(c, outer, 2, C.deepBlue);
    punch(c, inner);
    strokeShape(c, inner, 2, C.deepBlue);
    return c;
  }, `头像框·${label}`, [16, 16, 96, 96]);
}

// M. 技能栏（4）
add('uic_skill_slot_normal', [96, 96], () =>
  drawBox(96, 96, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.1), border: C.tideCyan, radius: 12, seed: 131, inner: { x: 10, y: 10, w: 76, h: 76, r: 8, border: C.tideCyan } }),
'技能槽·普通', [10, 10, 76, 76]);
add('uic_skill_slot_cooldown', [96, 96], () => {
  const c = drawBox(96, 96, { fill: C.eclipseBlack, fill2: lighten(C.eclipseBlack, 0.08), border: C.deepBlue, radius: 12, seed: 132, inner: { x: 10, y: 10, w: 76, h: 76, r: 8, border: C.deepBlue } });
  // 冷却遮罩：右上到左下的斜向半透明
  for (let y = 10; y < 86; y++) {
    for (let x = 10; x < 86; x++) {
      const p = (y * 96 + x) * 4;
      if (c.data[p + 3] === 0) continue;
      const t = (x - 10 + (y - 10)) / 152;
      if (t < 0.55) blend(c, x, y, C.eclipseBlack, 0.55);
    }
  }
  return c;
}, '技能槽·冷却', [10, 10, 76, 76]);
add('uic_skill_slot_selected', [96, 96], () =>
  drawBox(96, 96, { fill: C.gold, fill2: darken(C.gold, 0.2), border: darken(C.gold, 0.55), radius: 12, seed: 133, accent: C.warmOrange, inner: { x: 10, y: 10, w: 76, h: 76, r: 8, border: darken(C.gold, 0.55) } }),
'技能槽·选中', [10, 10, 76, 76]);
add('uic_awake_slot', [96, 96], () => {
  const c = drawBox(96, 96, { fill: C.gold, fill2: darken(C.gold, 0.25), border: darken(C.gold, 0.55), radius: 14, seed: 134, accent: C.warmOrange, inner: { x: 12, y: 12, w: 72, h: 72, r: 8, border: darken(C.gold, 0.55) } });
  for (const [cx, cy] of [[12, 12], [84, 12], [12, 84], [84, 84]]) {
    fillShape(c, (x, y) => sdCircle(x, y, cx, cy, 6), () => C.warmOrange);
    fillShape(c, (x, y) => sdCircle(x, y, cx, cy, 3), () => C.moonWhite);
  }
  return c;
}, '觉醒槽', [12, 12, 72, 72]);

// N. 潮汐机制（3）
add('uic_tide_scale', [96, 320], () => {
  const c = canvas(96, 320);
  const body = (x, y) => sdRoundRect(x, y, 30, 6, 36, 308, 10);
  fillShape(c, body, (x, y) => watercolor(C.deepBlue, lighten(C.deepBlue, 0.1), x, y, 6, 314, 141));
  strokeShape(c, body, 2, C.tideCyan);
  // 刻度
  for (let i = 0; i <= 10; i++) {
    const y = 20 + i * 28;
    const long = i % 5 === 0;
    for (let yy = y; yy < y + 2; yy++) {
      for (let x = long ? 36 : 42; x < (long ? 60 : 54); x++) blend(c, x, yy, long ? C.gold : C.moonWhite, 0.9);
    }
  }
  return c;
}, '潮位刻度尺');
add('uic_tide_arrow', [48, 48], () => {
  const c = canvas(48, 48);
  const pts = [[24, 6], [40, 30], [8, 30]];
  fillPolygon(c, pts, (x, y) => watercolor(C.tideCyan, darken(C.tideCyan, 0.25), x, y, 6, 30, 142));
  const outline = (x, y) => {
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      best = Math.min(best, sdSegment(x, y, ax, ay, bx, by));
    }
    return best - 1.25;
  };
  strokeShape(c, outline, 2.5, C.deepBlue);
  for (let y = 32; y < 42; y++) for (let x = 20; x < 28; x++) blend(c, x, y, C.deepBlue, 0.9);
  return c;
}, '潮位指示箭头');
add('uic_wing_ring', [128, 128], () => {
  const c = canvas(128, 128);
  const ring = (x, y) => Math.abs(sdCircle(x, y, 64, 64, 52)) - 8;
  fillShape(c, ring, (x, y) => {
    const a = Math.atan2(y - 64, x - 64);
    const t = (a + Math.PI) / (Math.PI * 2);
    return watercolor(mix(C.tideCyan, C.gold, t), mix(darken(C.tideCyan, 0.2), darken(C.gold, 0.2), t), x, y, 8, 120, 143);
  });
  strokeShape(c, (x, y) => Math.abs(sdCircle(x, y, 64, 64, 60)) - 1, 2, C.deepBlue);
  strokeShape(c, (x, y) => Math.abs(sdCircle(x, y, 64, 64, 44)) - 1, 2, C.deepBlue);
  // 刻度点
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    fillShape(c, (x, y) => sdCircle(x, y, 64 + Math.cos(a) * 52, 64 + Math.sin(a) * 52, 3), () => C.moonWhite);
  }
  return c;
}, '翼能环', [20, 20, 88, 88]);

// O. 事件 / 商店（3）
for (const [st, label] of [['normal', '普通'], ['down', '按下']]) {
  add(`uic_event_option_${st}`, [480, 72], () => {
    const c = drawBox(480, 72, { fill: C.deepBlue, fill2: lighten(C.deepBlue, 0.1), border: C.tideCyan, radius: 12, state: st, seed: 151 });
    // 左侧强调条
    for (let y = 10; y < 62; y++) for (let x = 10; x < 18; x++) blend(c, x, y, st === 'down' ? darken(C.gold, 0.2) : C.gold, 0.95);
    return c;
  }, `事件选项按钮·${label}`);
}
add('uic_shop_shelf', [160, 160], () => {
  const c = drawBox(160, 160, { fill: darken(C.deepBlue, 0.1), fill2: C.deepBlue, border: C.tideCyan, radius: 14, seed: 152 });
  // 货架横板 + 价格条
  for (let y = 118; y < 124; y++) for (let x = 12; x < 148; x++) blend(c, x, y, C.tideCyan, 0.85);
  const price = (x, y) => sdRoundRect(x, y, 12, 128, 136, 22, 8);
  fillShape(c, price, (x, y) => watercolor(C.eclipseBlack, lighten(C.eclipseBlack, 0.15), x, y, 128, 150, 153));
  strokeShape(c, price, 2, C.gold);
  fillShape(c, (x, y) => sdCircle(x, y, 26, 139, 6), () => C.gold);
  return c;
}, '商店货架格');

// P. 引导（2）
add('uic_guide_tap', [64, 64], () => {
  const c = canvas(64, 64);
  const outer = (x, y) => Math.abs(sdCircle(x, y, 32, 32, 26)) - 3;
  fillShape(c, outer, (x, y) => watercolor(C.gold, darken(C.gold, 0.2), x, y, 6, 58, 161));
  strokeShape(c, (x, y) => Math.abs(sdCircle(x, y, 32, 32, 29)) - 1, 1.5, C.deepBlue);
  fillShape(c, (x, y) => sdCircle(x, y, 32, 32, 9), (x, y) => watercolor(C.moonWhite, darken(C.moonWhite, 0.1), x, y, 23, 41, 162));
  strokeShape(c, (x, y) => sdCircle(x, y, 32, 32, 9), 2, C.deepBlue);
  return c;
}, '引导点击光圈（原「手指指示」，脚本绘制更稳）');
add('uic_guide_bubble', [320, 96], () => {
  const c = canvas(320, 96);
  const body = (x, y) => sdRoundRect(x, y, 4, 4, 312, 72, 14);
  fillShape(c, body, (x, y) => watercolor(C.moonWhite, darken(C.moonWhite, 0.1), x, y, 4, 76, 171));
  strokeShape(c, body, 2, C.deepBlue);
  // 气泡尖角
  fillPolygon(c, [[140, 74], [160, 74], [150, 92]], (x, y) => watercolor(C.moonWhite, darken(C.moonWhite, 0.1), x, y, 74, 92, 172));
  fillSegments(c, [[140, 76, 150, 92], [160, 76, 150, 92]], 2, C.deepBlue);
  return c;
}, '引导气泡框');

// Q. 图标（15）：底部 tab 5 + 天赋 10（第六包，替换首字徽记占位）
// 圆徽底 + 水彩字形 + 深蓝描边，与既有 UI 视觉语言一致。
function iconBadge(fill, seed) {
  const c = canvas(96, 96);
  const sd = (x, y) => sdCircle(x, y, 48, 48, 42);
  fillShape(c, sd, (x, y) => watercolor(fill, darken(fill, 0.28), x, y, 6, 90, seed));
  strokeShape(c, (x, y) => sd(x, y) + 3, 2, C.gold, 0.85);
  strokeShape(c, sd, 2.5, C.deepBlue);
  return c;
}
const glyph = (c, pts, col) => {
  fillPolygon(c, pts, (x, y) => watercolor(col, darken(col, 0.2), x, y, 10, 86, 201));
  const outline = (x, y) => {
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      best = Math.min(best, sdSegment(x, y, ax, ay, bx, by));
    }
    return best - 1.2;
  };
  strokeShape(c, outline, 2.4, C.deepBlue);
};
const disc = (c, cx, cy, r, col) => {
  fillShape(c, (x, y) => sdCircle(x, y, cx, cy, r), (x, y) => watercolor(col, darken(col, 0.2), x, y, cy - r, cy + r, 202));
  strokeShape(c, (x, y) => sdCircle(x, y, cx, cy, r), 2.4, C.deepBlue);
};
const bar = (c, x, y, w, h, r, col) => {
  const sd = (px, py) => sdRoundRect(px, py, x, y, w, h, r);
  fillShape(c, sd, (px, py) => watercolor(col, darken(col, 0.2), px, py, y, y + h, 203));
  strokeShape(c, sd, 2.4, C.deepBlue);
};
const feather = (c, col) => {
  glyph(c, [[62, 18], [70, 30], [58, 62], [38, 78], [34, 74], [44, 48], [52, 28]], col);
  fillSegments(c, [[60, 24, 38, 76]], 3, C.deepBlue);
  fillSegments(c, [[54, 40, 64, 38], [48, 54, 60, 52]], 2.4, C.deepBlue);
};
const wave = (c, col, y0) => {
  const pts = [];
  for (let x = 20; x <= 76; x += 4) pts.push([x, y0 + Math.sin((x - 20) / 56 * Math.PI * 2) * 6]);
  for (let x = 76; x >= 20; x -= 4) pts.push([x, y0 + 14 + Math.sin((x - 20) / 56 * Math.PI * 2) * 6]);
  glyph(c, pts, col);
};

add('uic_tab_icon_char', [96, 96], () => {
  const c = iconBadge(C.tideCyan, 211);
  disc(c, 48, 34, 11, C.moonWhite);
  glyph(c, [[30, 78], [34, 56], [62, 56], [66, 78]], C.moonWhite);
  feather(c, C.gold);
  return c;
}, '底部 tab 图标·角色');
add('uic_tab_icon_shop', [96, 96], () => {
  const c = iconBadge(C.gold, 212);
  glyph(c, [[28, 40], [68, 40], [64, 80], [32, 80]], C.moonWhite);
  fillSegments(c, [[38, 40, 38, 30], [38, 30, 58, 30], [58, 30, 58, 40]], 5, C.deepBlue);
  disc(c, 48, 60, 9, C.gold);
  return c;
}, '底部 tab 图标·商城');
add('uic_tab_icon_home', [96, 96], () => {
  const c = iconBadge(C.tideCyan, 213);
  glyph(c, [[48, 20], [76, 46], [66, 46], [66, 66], [30, 66], [30, 46], [20, 46]], C.moonWhite);
  wave(c, C.tideCyan, 66);
  return c;
}, '底部 tab 图标·主页');
add('uic_tab_icon_gacha', [96, 96], () => {
  const c = iconBadge(Q['史诗'], 214);
  bar(c, 26, 44, 44, 34, 6, C.moonWhite);
  bar(c, 22, 34, 52, 14, 6, C.gold);
  feather(c, C.tideCyan);
  return c;
}, '底部 tab 图标·羽匣');
add('uic_tab_icon_settings', [96, 96], () => {
  const c = iconBadge(C.deepBlue, 215);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    bar(c, 48 + Math.cos(a) * 24 - 6, 48 + Math.sin(a) * 24 - 6, 12, 12, 3, C.moonWhite);
  }
  disc(c, 48, 48, 20, C.moonWhite);
  disc(c, 48, 48, 9, C.tideCyan);
  return c;
}, '底部 tab 图标·设置');

const talentIcons = [
  ['chaoli', '潮力', C.dangerRed, (c) => { glyph(c, [[54, 16], [30, 54], [45, 54], [40, 80], [68, 42], [52, 42]], C.gold); }],
  ['chaojia', '潮甲', C.tideCyan, (c) => { glyph(c, [[48, 18], [70, 26], [70, 48], [48, 80], [26, 48], [26, 26]], C.moonWhite); wave(c, C.tideCyan, 50); }],
  ['jixing', '疾行', C.tideCyan, (c) => { fillSegments(c, [[24, 34, 58, 34], [18, 50, 62, 50], [26, 66, 54, 66]], 7, C.moonWhite); glyph(c, [[62, 26], [80, 50], [62, 74]], C.gold); }],
  ['shibei', '拾贝', C.gold, (c) => { disc(c, 48, 52, 24, C.moonWhite); fillSegments(c, [[48, 52, 48, 30], [48, 52, 30, 40], [48, 52, 66, 40], [48, 52, 28, 58], [48, 52, 68, 58]], 3, C.tideCyan); disc(c, 48, 52, 7, C.gold); }],
  ['bowen', '博闻', Q['稀有'], (c) => { glyph(c, [[48, 30], [30, 22], [30, 72], [48, 80]], C.moonWhite); glyph(c, [[48, 30], [66, 22], [66, 72], [48, 80]], lighten(C.moonWhite, 0.05)); fillSegments(c, [[48, 30, 48, 80]], 3, C.deepBlue); }],
  ['fengrui', '锋锐', C.dangerRed, (c) => { glyph(c, [[64, 16], [72, 24], [44, 62], [34, 58]], C.moonWhite); bar(c, 28, 58, 22, 9, 4, C.gold); fillSegments(c, [[34, 72, 26, 80]], 6, C.deepBlue); }],
  ['jianren', '坚韧', C.deepBlue, (c) => { glyph(c, [[48, 16], [74, 34], [64, 76], [32, 76], [22, 34]], C.tideCyan); glyph(c, [[48, 30], [62, 40], [56, 64], [40, 64], [34, 40]], C.moonWhite); }],
  ['fengyu', '丰羽', Q['史诗'], (c) => { feather(c, C.moonWhite); disc(c, 68, 68, 10, C.gold); fillSegments(c, [[68, 62, 68, 74], [62, 68, 74, 68]], 4, C.deepBlue); }],
  ['boxue', '博学', Q['稀有'], (c) => { bar(c, 24, 30, 48, 12, 5, C.gold); glyph(c, [[32, 42], [64, 42], [58, 66], [38, 66]], C.moonWhite); fillSegments(c, [[72, 36, 72, 58]], 4, C.gold); disc(c, 72, 63, 5, C.gold); }],
  ['chaomubihu', '潮母庇护', C.tideCyan, (c) => { wave(c, C.moonWhite, 30); wave(c, C.gold, 52); disc(c, 48, 28, 8, C.gold); }],
];
for (const [id, label, bg, draw] of talentIcons) {
  add(`uic_talent_icon_${id}`, [96, 96], () => {
    const c = iconBadge(bg, 220 + id.length);
    draw(c);
    return c;
  }, `天赋图标·${label}`);
}

// ---------- 输出 ----------
const tier = spec.tiers[TIER];
if (!tier) {
  console.error(`规格里没有 ${TIER} tier，先在 art/spec/asset-spec.json 里加`);
  process.exit(2);
}

if (opt.list) {
  console.log(`UI 组件清单（${items.length} 个）:`);
  for (const it of items) console.log(`  ${it.id.padEnd(30)} ${it.size.join('×').padEnd(10)} ${it.note}`);
  process.exit(0);
}

const selected = opt.only ? items.filter((it) => opt.only.includes(it.id)) : items;
if (opt.only && selected.length !== opt.only.length) {
  const have = new Set(items.map((i) => i.id));
  console.error(`未知 id: ${opt.only.filter((id) => !have.has(id)).join(', ')}`);
  process.exit(2);
}

const sizes = new Set(tier.sizes.map((s) => s.join('x')));
let written = 0;
for (const it of selected) {
  const [w, h] = it.size;
  if (!sizes.has(`${w}x${h}`)) console.warn(`! ${it.id} 的尺寸 ${w}×${h} 不在 ${TIER} tier 的 sizes 里，先补规格`);
  const img = it.draw();
  if (img.width !== w || img.height !== h) {
    console.error(`✗ ${it.id} 实际 ${img.width}×${img.height} ≠ 声明 ${w}×${h}`);
    process.exit(1);
  }
  const dir = path.join(opt.out, it.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = `${tier.prefix}_${it.id}.png`;
  fs.writeFileSync(path.join(dir, file), encodePng({ width: w, height: h, data: img.data }));
  const manifest = {
    id: it.id,
    tier: TIER,
    ...(opt.stage ? { stage: opt.stage } : {}),
    fps: spec.fps,
    anchor: spec.anchors[tier.anchor],
    size: [w, h],
    palette: 'default',
    source: {
      method: 'manual',
      model: 'tools/gen-ui.mjs',
      draft: 'tools/gen-ui.mjs',
      date: new Date().toISOString().slice(0, 10),
      note: `脚本程序化绘制（${it.note}）。UI 组件要求像素级对齐与三态一致，不走 AI 生图。`,
    },
    file,
    ...(it.inner ? { inner: it.inner } : {}),
  };
  fs.writeFileSync(path.join(dir, `${it.id}.manifest.json`), JSON.stringify(manifest, null, 2) + '\n');
  written++;
}
console.log(`✓ 写出 ${written} 个 UI 组件 → ${opt.out}/`);
console.log('下一步: node tools/atlas.mjs && node tools/manifest.mjs && node tools/art-check.mjs --strict');
