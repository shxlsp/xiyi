#!/usr/bin/env node
// 美术资产校验器：npm run art:check
// 规则来源：《汐翼-美术规格契约.md》R1–R8，机器可读规格见 art/spec/asset-spec.json
// 零依赖：PNG 解析见 ./png.mjs
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, readPngHeader, hexToRgb, rgbToHex } from './png.mjs';

function parseArgs(argv) {
  const opt = {
    dir: 'art/src',
    spec: 'art/spec/asset-spec.json',
    atlasDir: 'art/game/atlas',
    strict: false,
    loose: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') opt.dir = argv[++i];
    else if (a === '--spec') opt.spec = argv[++i];
    else if (a === '--atlas-dir') opt.atlasDir = argv[++i];
    else if (a === '--strict') opt.strict = true;
    else if (a === '--loose') opt.loose = true;
    else if (a === '--json') opt.json = true;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/art-check.mjs [--dir art/src] [--spec art/spec/asset-spec.json] [--atlas-dir art/game/atlas] [--strict] [--loose] [--json]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const specPath = path.resolve(opt.spec);
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
const palettePath = path.resolve(path.dirname(specPath), spec.paletteFile);
const palette = JSON.parse(fs.readFileSync(palettePath, 'utf8'));

function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const d = max - min;
  let h = 0;
  if (d > 0) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let [r, g, b] = [0, 0, 0];
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/**
 * 色系（family）：把每个色板色展开成一组明暗变体。
 * 水彩必然有过渡色，只认「精确色值」会把正常的明暗变化全部判成色差。
 */
function buildFamily(colorList) {
  const out = [];
  for (const c of colorList) {
    const { h, s, v } = rgbToHsv(...c.rgb);
    for (const k of [0.3, 0.45, 0.6, 0.75, 0.9, 1.0, 1.15, 1.35, 1.6]) {
      const vv = Math.min(1, v * k);
      const ss = k < 0.7 ? s * (0.6 + (0.4 * k) / 0.7) : s;
      out.push(hsvToRgb(h, ss, vv));
    }
    out.push(hsvToRgb(h, s * 0.45, Math.min(1, v * 1.2))); // 淡彩
  }
  return out;
}

const paletteSets = spec.paletteSets || { default: ['colors'], fx: ['colors'] };
/** 色板分组既可能是数组（colors），也可能是带 colors 字段的对象（auxiliary / systemColors） */
const colorGroup = (g) => {
  const v = palette[g];
  return Array.isArray(v) ? v : v?.colors || [];
};
/**
 * 特效的色相集合：加法混合的光效在黑底上必然被提亮（深海蓝 #0E2A47 的光晕会变成 #5599FF），
 * 亮度与饱和度都会大幅偏移，只有色相是稳定属性，所以 fx 按色相归属判定。
 */
function buildHues(colorList) {
  return colorList
    .map((c) => rgbToHsv(...c.rgb))
    .filter((hsv) => hsv.s >= 0.15)
    .map((hsv) => hsv.h);
}

const families = {};
for (const [setName, groupNames] of Object.entries(paletteSets)) {
  if (typeof groupNames === 'string') continue; // note 字段
  const colors = groupNames.flatMap((g) => colorGroup(g).map((c) => ({ ...c, rgb: hexToRgb(c.hex) })));
  families[setName] = { colors, family: buildFamily(colors), hues: buildHues(colors), hueMode: setName === 'fx' };
}
const familyFor = (tier) => (tier && tier.prefix === 'fx' ? families.fx : families.default) || families.default;

const results = [];
const add = (asset, rule, level, msg) => results.push({ asset, rule, level, msg });
const info = (asset, rule, msg) => add(asset, rule, 'info', msg);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function analysePixels(img, set) {
  const { width, height, data } = img;
  const paletteRgb = set.colors;
  const family = set.family;
  const total = width * height;
  const step = Math.max(1, Math.floor(total / 20000));
  let sampled = 0;
  let inPalette = 0;
  let inFamily = 0;
  let transparent = 0;
  const buckets = new Map();

  for (let i = 0; i < total; i += step) {
    const p = i * 4;
    const a = data[p + 3];
    if (a < 8) {
      transparent++;
      continue;
    }
    sampled++;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    let best = Infinity;
    for (const c of paletteRgb) {
      const d = Math.hypot(r - c.rgb[0], g - c.rgb[1], b - c.rgb[2]);
      if (d < best) best = d;
    }
    if (best <= spec.paletteTolerance) inPalette++;
    if (set.hueMode) {
      const { h, s: sat } = rgbToHsv(r, g, b);
      if (sat < 0.1) inFamily++; // 白 / 灰光晕：任何色相加法混合到高亮都会泛白
      else {
        let bestHue = Infinity;
        for (const ph of set.hues) {
          const d = Math.abs(h - ph);
          const dd = Math.min(d, 360 - d);
          if (dd < bestHue) bestHue = dd;
        }
        if (bestHue <= (spec.fxHueTolerance ?? 30)) inFamily++;
      }
    } else {
      let bestFamily = Infinity;
      for (const c of family) {
        const d = Math.hypot(r - c[0], g - c[1], b - c[2]);
        if (d < bestFamily) bestFamily = d;
      }
      if (bestFamily <= (spec.paletteFamilyTolerance ?? 30)) inFamily++;
    }
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }

  const dominant = [...buckets.entries()]
    .sort((x, y) => y[1] - x[1])
    .slice(0, 5)
    .map(([key, count]) => ({
      hex: rgbToHex(((key >> 8) & 0xf) * 17, ((key >> 4) & 0xf) * 17, (key & 0xf) * 17),
      pct: +((count / Math.max(1, sampled)) * 100).toFixed(1),
    }));

  // 四角 + 1px 边框透明率
  const cornerAlpha = [
    data[3],
    data[(width - 1) * 4 + 3],
    data[(height - 1) * width * 4 + 3],
    data[((height - 1) * width + (width - 1)) * 4 + 3],
  ];
  let ringTotal = 0;
  let ringTransparent = 0;
  const ring = (x, y) => {
    ringTotal++;
    if (data[(y * width + x) * 4 + 3] === 0) ringTransparent++;
  };
  for (let x = 0; x < width; x++) {
    ring(x, 0);
    ring(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    ring(0, y);
    ring(width - 1, y);
  }

  return {
    sampled,
    inPalettePct: +((inPalette / Math.max(1, sampled)) * 100).toFixed(1),
    inFamilyPct: +((inFamily / Math.max(1, sampled)) * 100).toFixed(1),
    transparentPct: +((transparent / Math.max(1, total / step)) * 100).toFixed(1),
    dominant,
    cornersOpaque: cornerAlpha.some((a) => a > 0),
    ringTransparentPct: +((ringTransparent / Math.max(1, ringTotal)) * 100).toFixed(1),
  };
}

function checkImage(asset, file, tier, manifestSize) {
  const rel = path.relative(process.cwd(), file);
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    add(asset, 'R5', 'fail', `文件不存在: ${rel}`);
    return;
  }
  let header;
  try {
    header = readPngHeader(buf);
  } catch (e) {
    add(asset, 'R2', 'fail', `${rel} 无法解析: ${e.message}`);
    return;
  }

  // R2 尺寸
  const allowed = tier?.sizes;
  if (allowed && !allowed.some(([w, h]) => w === header.width && h === header.height)) {
    add(
      asset,
      'R2',
      'fail',
      `${rel} 尺寸 ${header.width}×${header.height} 不在规格内（允许: ${allowed.map(([w, h]) => `${w}×${h}`).join(' / ')}）`,
    );
  }
  if (manifestSize && (manifestSize[0] !== header.width || manifestSize[1] !== header.height)) {
    add(asset, 'R2', 'fail', `${rel} 实际 ${header.width}×${header.height} 与 manifest.size ${manifestSize.join('×')} 不一致`);
  }

  const img = decodePng(buf);
  const stats = analysePixels(img, familyFor(tier));

  // R3 透明底
  const needAlpha = tier ? tier.alpha : true;
  // tier 可覆盖三项判据：整块圆角矩形类的 UI 组件（四角不透明 / 透明占比极低 / 贴边都是正常形态）
  const minTransparentPct =
    tier?.minTransparentPct ?? (tier && tier.prefix === 'fx' ? (spec.fxMinTransparentPct ?? 1) : 5);
  const allowOpaqueCorners = tier?.allowOpaqueCorners === true;
  const allowEdgeTouch = tier?.allowEdgeTouch === true;
  if (needAlpha) {
    if (!header.hasAlpha) add(asset, 'R3', 'fail', `${rel} 缺少 alpha 通道（需要透明底）`);
    else if (stats.cornersOpaque && !allowOpaqueCorners) add(asset, 'R3', 'fail', `${rel} 四角不透明，疑似未抠图`);
    else if (stats.transparentPct < minTransparentPct) {
      // 特效允许整格铺满光效（四角透明才是「已抠图」的判据），精灵仍要求 > 5%
      add(asset, 'R3', 'fail', `${rel} 透明像素仅 ${stats.transparentPct}%，疑似未抠图`);
    }
    else if (stats.ringTransparentPct < 99 && !allowEdgeTouch) {
      add(asset, 'R3', 'warn', `${rel} 主体贴边（1px 边框透明率 ${stats.ringTransparentPct}%），建议留 1px 透明边防合图串色`);
    }
  } else if (header.hasAlpha) {
    add(asset, 'R3', 'warn', `${rel} 底图不应带 alpha 通道（浪费体积）`);
  }

  // R6 色板（按「色系」判定：水彩的明暗过渡不算色差）
  // tier.skipPaletteCheck：UI 组件按设计会用系统色（危险红 / 品质色），这些色不参与精灵色板统计
  if (stats.sampled > 0 && tier?.skipPaletteCheck !== true) {
    const dominant = stats.dominant.slice(0, 3).map((d) => `${d.hex} ${d.pct}%`).join(', ');
    if (stats.inFamilyPct < spec.paletteWarnBelowPct) {
      add(
        asset,
        'R6',
        'warn',
        `${rel} 色系内像素仅 ${stats.inFamilyPct}%（阈值 ${spec.paletteWarnBelowPct}%，精确色值 ${stats.inPalettePct}%），主色: ${dominant}`,
      );
    } else {
      info(asset, 'R6', `${rel} 色系内 ${stats.inFamilyPct}%（精确色值 ${stats.inPalettePct}%），主色: ${dominant}`);
    }
  }

  return { bytes: buf.length, width: header.width, height: header.height, stats };
}

function checkManifest(manifestFile, referenced) {
  const asset = path.basename(manifestFile).replace(/\.manifest\.json$/, '');
  let m;
  try {
    m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch (e) {
    add(asset, 'R5', 'fail', `manifest 不是合法 JSON: ${e.message}`);
    return;
  }
  const dir = path.dirname(manifestFile);

  // R5 清单完整性
  for (const field of ['id', 'tier', 'source']) {
    if (m[field] === undefined) add(asset, 'R5', 'fail', `manifest 缺少必填字段 "${field}"`);
  }
  if (m.id && m.id !== asset) add(asset, 'R5', 'fail', `manifest.id "${m.id}" 与文件名 "${asset}" 不一致`);
  if (!m.source || !m.source.method) add(asset, 'R5', 'fail', 'manifest.source.method 必填（ai / ai+manual / manual / outsource）');

  const tier = spec.tiers[m.tier];
  if (!tier) {
    add(asset, 'R5', 'fail', `未知的 tier "${m.tier}"（可选: ${Object.keys(spec.tiers).join(' / ')}）`);
    return;
  }
  const trial = m.stage === 'trial';
  if (trial) info(asset, 'R4', '试产资产（stage=trial）：动作完整性与帧数只告警，不阻断');

  if (m.fps !== undefined && m.fps !== spec.fps) add(asset, 'R3', 'fail', `fps 必须为 ${spec.fps}，当前 ${m.fps}`);
  if (m.anchor) {
    const want = spec.anchors[tier.anchor];
    if (m.anchor[0] !== want[0] || m.anchor[1] !== want[1]) {
      add(asset, 'R3', 'fail', `anchor 必须为 [${want.join(', ')}]（${tier.anchor}），当前 [${m.anchor.join(', ')}]`);
    }
  }

  const files = [];
  if (tier.animated && tier.flatFrames) {
    // fx：扁平帧序列
    const frames = m.frames;
    if (!Array.isArray(frames) || frames.length === 0) {
      add(asset, 'R5', 'fail', 'manifest.frames 必须是非空数组');
      return;
    }
    const [lo, hi] = tier.frameRange;
    if (frames.length < lo || frames.length > hi) {
      add(asset, 'R4', 'fail', `特效帧数 ${frames.length} 不在 ${lo}–${hi} 范围内`);
    }
    frames.forEach((f, i) => {
      const expect = `${tier.prefix}_${m.id}_${String(i).padStart(2, '0')}.png`;
      if (f !== expect) add(asset, 'R1', 'fail', `第 ${i} 帧命名应为 ${expect}，实际 ${f}`);
      files.push(f);
    });
  } else if (tier.animated) {
    const mode = m.mode;
    if (!['strict', 'keyframe'].includes(mode)) {
      add(asset, 'R4', 'fail', 'manifest.mode 必须是 "strict"（完整逐帧）或 "keyframe"（关键帧 + 代码补间）');
      return;
    }
    const actions = m.actions || {};
    const required = Object.keys(tier.strict);
    for (const action of required) {
      if (!actions[action]) {
        add(asset, 'R4', trial ? 'warn' : 'fail', `缺少动作 "${action}"（固定动作集: ${required.join(' / ')}）`);
        continue;
      }
      const frames = actions[action];
      if (!Array.isArray(frames) || frames.length === 0) {
        add(asset, 'R5', trial ? 'warn' : 'fail', `动作 ${action} 的帧列表为空`);
        continue;
      }
      const want = tier[mode === 'strict' ? 'strict' : 'key'][action];
      if (mode === 'strict' && frames.length !== want) {
        add(asset, 'R4', trial ? 'warn' : 'fail', `动作 ${action} 帧数 ${frames.length} ≠ 规格 ${want}`);
      } else if (mode === 'keyframe' && frames.length < want) {
        add(asset, 'R4', trial ? 'warn' : 'fail', `动作 ${action} 关键帧 ${frames.length} < 最少 ${want}`);
      }
      frames.forEach((f, i) => {
        const expect = `${tier.prefix}_${m.id}_${action}_${String(i).padStart(2, '0')}.png`;
        if (f !== expect) add(asset, 'R1', 'fail', `动作 ${action} 第 ${i} 帧命名应为 ${expect}，实际 ${f}`);
        files.push(f);
      });
    }
    for (const action of Object.keys(actions)) {
      if (!required.includes(action)) add(asset, 'R4', 'warn', `未在规格内的动作 "${action}"（新增动作走追加帧，不改现有帧）`);
    }
  } else {
    const f = m.file;
    if (!f) {
      add(asset, 'R5', 'fail', 'manifest.file 必填');
      return;
    }
    const re = new RegExp(`^${tier.prefix}_${m.id}(_[a-z0-9]+)?\\.png$`);
    if (!re.test(f)) add(asset, 'R1', 'fail', `文件命名应为 ${tier.prefix}_${m.id}.png（或 ${tier.prefix}_${m.id}_<variant>.png），实际 ${f}`);
    files.push(f);
  }

  let bytes = 0;
  for (const f of files) {
    const full = path.join(dir, f);
    referenced.add(path.resolve(full));
    const r = checkImage(asset, full, tier, m.size);
    if (r) {
      bytes += r.bytes;
      if (r.bytes > 1024 * 1024) add(asset, 'R8', 'warn', `${f} 单文件 ${(r.bytes / 1024 / 1024).toFixed(2)}MB，建议压缩或降分辨率`);
    }
  }
  info(asset, 'R8', `共 ${files.length} 个文件，源文件合计 ${(bytes / 1024).toFixed(0)}KB`);
}

function checkAtlas(file) {
  const name = path.basename(file);
  let atlas;
  try {
    atlas = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    add(name, 'R7', 'fail', `atlas 不是合法 JSON: ${e.message}`);
    return;
  }
  const [maxW, maxH] = spec.atlas.maxSize;
  const gap = spec.atlas.minGap;
  const [w, h] = atlas.size || [0, 0];
  if (w > maxW || h > maxH) add(name, 'R7', 'fail', `图集 ${w}×${h} 超过上限 ${maxW}×${maxH}`);
  const frames = atlas.frames || [];
  frames.forEach((f) => {
    if (f.x < 0 || f.y < 0 || f.x + f.w > w || f.y + f.h > h) add(name, 'R7', 'fail', `帧 ${f.name} 超出图集边界`);
  });
  for (let i = 0; i < frames.length; i++) {
    for (let j = i + 1; j < frames.length; j++) {
      const a = frames[i];
      const b = frames[j];
      const sepX = a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x;
      const sepY = a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y;
      if (!sepX && !sepY) add(name, 'R7', 'fail', `帧 ${a.name} 与 ${b.name} 间距不足 ${gap}px 或重叠`);
    }
  }
  info(name, 'R7', `图集 ${w}×${h}，${frames.length} 帧，间距检查完成`);
}

function checkLoosePng(file) {
  const asset = path.basename(file);
  const m = /^(char|enemy|fx|icon|ui|bg|mask|ill)_/.exec(asset);
  let tier = null;
  if (m) {
    const candidates = Object.values(spec.tiers).filter((t) => t.prefix === m[1]);
    if (candidates.length === 1) tier = candidates[0];
  }
  add(asset, 'R5', 'warn', '缺少 manifest（草稿阶段可接受，入库前必须补齐）');
  return checkImage(asset, file, tier, null);
}

// ---------- 主流程 ----------
const root = path.resolve(opt.dir);
if (!fs.existsSync(root)) {
  console.error(`目录不存在: ${root}`);
  process.exit(2);
}

const all = walk(root);
const manifests = all.filter((f) => f.endsWith('.manifest.json'));
const pngs = all.filter((f) => f.toLowerCase().endsWith('.png'));
// 图集不在 art/src 下（默认在 art/atlas），单独扫
const atlasDir = path.resolve(opt.atlasDir);
const atlases = walk(atlasDir).filter((f) => f.endsWith('.atlas.json'));
const referenced = new Set();

for (const mf of manifests) checkManifest(mf, referenced);
for (const af of atlases) checkAtlas(af);

if (opt.loose) {
  for (const png of pngs) checkLoosePng(png);
} else {
  for (const png of pngs) {
    if (!referenced.has(path.resolve(png))) {
      add(path.basename(png), 'R5', opt.strict ? 'fail' : 'warn', '未被任何 manifest 引用的孤儿文件');
    }
  }
}

const counts = { fail: 0, warn: 0, info: 0 };
for (const r of results) counts[r.level]++;

if (opt.json) {
  console.log(JSON.stringify({ dir: opt.dir, counts, results }, null, 2));
} else {
  const order = { fail: 0, warn: 1, info: 2 };
  const byAsset = new Map();
  for (const r of results) {
    if (!byAsset.has(r.asset)) byAsset.set(r.asset, []);
    byAsset.get(r.asset).push(r);
  }
  for (const [asset, list] of byAsset) {
    list.sort((a, b) => order[a.level] - order[b.level]);
    console.log(`\n${asset}`);
    for (const r of list) {
      const tag = r.level === 'fail' ? '✗ FAIL' : r.level === 'warn' ? '! WARN' : '· info';
      console.log(`  ${tag}  [${r.rule}] ${r.msg}`);
    }
  }
  console.log(
    `\n汇总: ${manifests.length} 个 manifest / ${pngs.length} 个 PNG / ${atlases.length} 个图集 — ` +
      `FAIL ${counts.fail} · WARN ${counts.warn} · info ${counts.info}`,
  );
  if (manifests.length === 0 && !opt.loose) {
    console.log('提示: 未找到任何 *.manifest.json。草稿目录请用 --loose 扫描。');
  }
}

process.exit(counts.fail > 0 ? 1 : 0);
