#!/usr/bin/env node
// 生成全量资产总清单 art/manifest.json：开发侧只需读这一个文件就能加载全部美术资源。
// 用法: node tools/manifest.mjs [--src art/src] [--atlas art/atlas] [--out art/manifest.json]
// 每帧都带上图集坐标（若已合图），因此「代码优先」路线可以直接用 JSON 建 SpriteFrame。
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const opt = { src: 'art/src', atlas: 'art/game/atlas', out: 'art/manifest.json' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--src') opt.src = argv[++i];
    else if (a === '--atlas') opt.atlas = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/manifest.mjs [--src art/src] [--atlas art/atlas] [--out art/manifest.json]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const spec = JSON.parse(fs.readFileSync('art/spec/asset-spec.json', 'utf8'));

const TIER_ORDER = Object.keys(spec.tiers);
const ACTION_ORDER = ['idle', 'move', 'attack', 'hit', 'death', 'phase'];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// 图集索引：帧名 → { image, x, y, w, h }
const atlasIndex = new Map();
const atlases = [];
for (const f of walk(opt.atlas).filter((x) => x.endsWith('.atlas.json')).sort()) {
  const a = JSON.parse(fs.readFileSync(f, 'utf8'));
  atlases.push({
    name: path.basename(f).replace(/\.atlas\.json$/, ''),
    image: path.posix.join(opt.atlas, a.image),
    size: a.size,
    frameCount: a.frames.length,
  });
  for (const fr of a.frames) atlasIndex.set(fr.name, { image: path.posix.join(opt.atlas, a.image), ...fr });
}

const assets = [];
let frameCount = 0;
let bytes = 0;
const byTier = {};

for (const mf of walk(opt.src).filter((x) => x.endsWith('.manifest.json'))) {
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const dir = path.dirname(mf);
  const relDir = path.relative('.', dir).split(path.sep).join('/');
  const tier = spec.tiers[m.tier] || {};

  const raw = [];
  if (Array.isArray(m.frames)) m.frames.forEach((f, i) => raw.push({ file: f, action: null, index: i }));
  else if (m.actions) {
    for (const action of Object.keys(m.actions).sort((a, b) => ACTION_ORDER.indexOf(a) - ACTION_ORDER.indexOf(b))) {
      m.actions[action].forEach((f, i) => raw.push({ file: f, action, index: i }));
    }
  } else if (m.file) raw.push({ file: m.file, action: null, index: 0 });

  const frames = raw.map((r) => {
    const name = r.file.replace(/\.png$/, '');
    const full = path.join(dir, r.file);
    const size = fs.existsSync(full) ? fs.statSync(full).size : 0;
    bytes += size;
    frameCount++;
    const rect = atlasIndex.get(name) || null;
    return {
      file: path.posix.join(relDir, r.file),
      name,
      action: r.action,
      index: r.index,
      bytes: size,
      atlas: rect ? { image: rect.image, x: rect.x, y: rect.y, w: rect.w, h: rect.h } : null,
    };
  });

  const entry = {
    id: m.id,
    tier: m.tier,
    group:
      (frames.find((f) => f.atlas)?.atlas?.image || '').replace(/^.*\//, '').replace(/\.png$/, '') ||
      (spec.assetAtlasGroup || {})[m.id] ||
      (spec.atlasGroups || {})[m.tier] ||
      null,
    stage: m.stage || 'final',
    mode: m.mode || null,
    fps: m.fps ?? spec.fps,
    size: m.size || null,
    anchor: m.anchor || spec.anchors[tier.anchor] || null,
    dir: relDir,
    frames,
  };
  if (m.actions) entry.actions = Object.keys(m.actions);
  if (m.basins) entry.basins = m.basins;
  if (m.coveragePct !== undefined) entry.coveragePct = m.coveragePct;
  if (m.water) entry.water = m.water;
  if (m.tileable) entry.tileable = true;
  if (m.inner) entry.inner = m.inner; // 镂空窗口 [x, y, w, h]，UI 组件排版 / 九宫格用
  if (m.label) entry.label = m.label;
  if (m.source) entry.source = m.source;
  assets.push(entry);

  byTier[m.tier] = byTier[m.tier] || { assets: 0, frames: 0, bytes: 0 };
  byTier[m.tier].assets++;
  byTier[m.tier].frames += frames.length;
  byTier[m.tier].bytes += frames.reduce((s, f) => s + f.bytes, 0);
}

assets.sort(
  (a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier) || a.id.localeCompare(b.id),
);

const out = {
  version: '1.0.0',
  generatedAt: new Date().toISOString().slice(0, 10),
  specVersion: spec.version,
  note: '由 tools/manifest.mjs 自动生成，勿手改。开发侧读这一个文件即可加载全部美术资源。',
  design: spec.design,
  fps: spec.fps,
  anchors: spec.anchors,
  atlases,
  assets,
  stats: {
    assetCount: assets.length,
    frameCount,
    bytes,
    byTier,
  },
};

fs.writeFileSync(opt.out, JSON.stringify(out, null, 2) + '\n');
console.log(
  `✓ ${assets.length} 个资产 / ${frameCount} 帧 / ${(bytes / 1024).toFixed(0)}KB → ${opt.out}`,
);
for (const t of TIER_ORDER) {
  if (!byTier[t]) continue;
  const s = byTier[t];
  console.log(`  ${t.padEnd(8)} ${String(s.assets).padStart(2)} 资产 ${String(s.frames).padStart(3)} 帧 ${(s.bytes / 1024).toFixed(0).padStart(5)}KB`);
}
