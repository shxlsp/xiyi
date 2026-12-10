#!/usr/bin/env node
// 交付层打包：把「game 可用的美术资产」收进 art/game/，与原始层彻底分开。
// 用法: node tools/pack-game.mjs [--src art/src] [--atlas art/atlas] [--out art/game]
//
// 两层资产都长期保留：
//   原始层  art-draft/（AI 草稿） + art/src/（切好的源帧）—— 返修用，不进包体
//   交付层  art/game/（图集 + 场景资源 + manifest.json）—— 引擎直接加载，进包体
//
// 原始层不计入抖音小游戏的包体（包体只算上传的代码包），所以保留原始资产零成本。
import fs from 'node:fs';
import path from 'node:path';

const SCENE_TIERS = new Set(['bg', 'mask', 'water', 'ill', 'illf', 'gacha']);
/** 不进图集的单帧 / 满版资产一律按「场景资源」原样拷进交付层（新增 tier 只要没进图集就自动走这里） */
const isSceneAsset = (asset) => SCENE_TIERS.has(asset.tier) || !asset.frames.some((f) => f.atlas);

function parseArgs(argv) {
  const opt = { src: 'art/src', atlas: 'art/atlas', out: 'art/game', manifest: 'art/manifest.json' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--src') opt.src = argv[++i];
    else if (a === '--atlas') opt.atlas = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--manifest') opt.manifest = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/pack-game.mjs [--src art/src] [--atlas art/atlas] [--out art/game]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
if (!fs.existsSync(opt.manifest)) {
  console.error(`缺少 ${opt.manifest}，先运行 npm run art:manifest`);
  process.exit(2);
}
const index = JSON.parse(fs.readFileSync(opt.manifest, 'utf8'));

// 只清理自己产出的部分：场景资源与清单。图集由 tools/atlas.mjs 直接生成在交付层，不动它。
fs.rmSync(path.join(opt.out, 'scene'), { recursive: true, force: true });
fs.mkdirSync(path.join(opt.out, 'atlas'), { recursive: true });

let bytes = 0;
const byTier = {};
const missing = [];
const copy = (from, to) => {
  if (!fs.existsSync(from)) {
    missing.push(from);
    return 0;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const size = fs.statSync(to).size;
  bytes += size;
  return size;
};

// 1) 图集已在交付层（art/game/atlas），只做存在性校验
const atlasMap = new Map();
for (const a of index.atlases) {
  const png = path.join(opt.out, 'atlas', path.basename(a.image));
  const json = path.join(opt.out, 'atlas', `${a.name}.atlas.json`);
  if (!fs.existsSync(png)) missing.push(png);
  if (!fs.existsSync(json)) missing.push(json);
  atlasMap.set(a.name, `atlas/${path.basename(a.image)}`);
}

// 2) 场景类单帧资源（底图 / 遮罩 / 水面）直接进交付层
for (const asset of index.assets) {
  if (!isSceneAsset(asset)) continue;
  for (const f of asset.frames) {
    const size = copy(f.file, path.join(opt.out, 'scene', asset.tier, asset.id, path.basename(f.file)));
    byTier[asset.tier] = (byTier[asset.tier] || 0) + size;
  }
  copy(path.join(asset.dir, `${asset.id}.manifest.json`), path.join(opt.out, 'scene', asset.tier, asset.id, `${asset.id}.manifest.json`));
}

// 3) 重写索引：路径全部相对 art/game
const packed = {
  version: index.version,
  generatedAt: new Date().toISOString().slice(0, 10),
  specVersion: index.specVersion,
  note: '由 tools/pack-game.mjs 生成，路径相对本目录（art/game）。原始层见 art/src 与 art-draft。',
  design: index.design,
  fps: index.fps,
  anchors: index.anchors,
  atlases: index.atlases.map((a) => ({ ...a, image: atlasMap.get(a.name) })),
  assets: index.assets.map((asset) => {
    const isScene = isSceneAsset(asset);
    const atlasName = asset.frames.find((f) => f.atlas)?.atlas?.image;
    const frames = asset.frames.map((f) => {
      const file = isScene
        ? `scene/${asset.tier}/${asset.id}/${path.basename(f.file)}`
        : `atlas/${path.basename(atlasName)}`;
      return {
        name: f.name,
        action: f.action,
        index: f.index,
        file,
        rect: f.atlas ? { x: f.atlas.x, y: f.atlas.y, w: f.atlas.w, h: f.atlas.h } : { x: 0, y: 0, w: asset.size[0], h: asset.size[1] },
      };
    });
    const entry = {
      id: asset.id,
      tier: asset.tier,
      stage: asset.stage,
      mode: asset.mode,
      fps: asset.fps,
      size: asset.size,
      anchor: asset.anchor,
      frames,
    };
    if (asset.actions) entry.actions = asset.actions;
    if (asset.basins) entry.basins = asset.basins;
    if (asset.coveragePct !== undefined) entry.coveragePct = asset.coveragePct;
    if (asset.water) entry.water = asset.water;
    if (asset.tileable) entry.tileable = true;
    if (asset.layer) entry.layer = asset.layer;
    return entry;
  }),
};

const outManifest = path.join(opt.out, 'manifest.json');
fs.writeFileSync(outManifest, JSON.stringify(packed, null, 2) + '\n');
bytes += fs.statSync(outManifest).size;

for (const a of index.atlases) {
  const p = path.join(opt.out, 'atlas', path.basename(a.image));
  if (fs.existsSync(p)) {
    byTier[`atlas:${a.name}`] = fs.statSync(p).size;
    bytes += fs.statSync(p).size;
  }
}

if (missing.length) {
  console.error(`✗ 缺失 ${missing.length} 个文件：`);
  missing.slice(0, 10).forEach((m) => console.error(`  ${m}`));
  process.exit(1);
}

console.log(`✓ 交付层 ${opt.out}/  合计 ${(bytes / 1024 / 1024).toFixed(2)}MB`);
for (const [k, v] of Object.entries(byTier).sort()) {
  console.log(`  ${k.padEnd(14)} ${(v / 1024).toFixed(0).padStart(6)}KB`);
}
console.log(`  ${'manifest.json'.padEnd(14)} ${(fs.statSync(outManifest).size / 1024).toFixed(0).padStart(6)}KB`);
console.log('  原始层保留：art/src（源帧）+ art-draft（草稿），不计入包体');
