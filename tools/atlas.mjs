#!/usr/bin/env node
// 合图：按契约 §8 把 art/src 下的帧打进图集，输出 art/atlas/<组>.png + <组>.atlas.json
// 用法: node tools/atlas.mjs [--src art/src] [--out art/atlas] [--gap 2] [--max 2048] [--groups char,enemy,fx]
// 帧按「高降序」货架式装箱；图集尺寸按实际占用收紧（不必是 2 的幂）。
// 单个分组超过 maxSize 时自动拆成 <组>_a / <组>_b … 分片（分片名与帧归属写进 <分片>.atlas.json）。
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';

function parseArgs(argv) {
  const opt = { src: 'art/src', out: 'art/game/atlas', gap: null, max: null, groups: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--src') opt.src = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--gap') opt.gap = +argv[++i];
    else if (a === '--max') opt.max = +argv[++i];
    else if (a === '--groups') opt.groups = argv[++i].split(',').filter(Boolean);
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/atlas.mjs [--src art/src] [--out art/game/atlas] [--gap 2] [--max 2048] [--groups char,enemy,fx]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const spec = JSON.parse(fs.readFileSync('art/spec/asset-spec.json', 'utf8'));
const gap = opt.gap ?? spec.atlas.minGap;
const [maxW, maxH] = opt.max ? [opt.max, opt.max] : spec.atlas.maxSize;
const groups = spec.atlasGroups || {};

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** 清单 → 帧列表（保持动作顺序） */
function framesOf(m) {
  if (Array.isArray(m.frames)) return m.frames.map((f, i) => ({ file: f, action: null, index: i }));
  if (m.actions) {
    const out = [];
    for (const action of Object.keys(m.actions)) {
      m.actions[action].forEach((f, i) => out.push({ file: f, action, index: i }));
    }
    return out;
  }
  if (m.file) return [{ file: m.file, action: null, index: 0 }];
  return [];
}

const manifests = walk(opt.src).filter((f) => f.endsWith('.manifest.json'));
const byGroup = new Map();
for (const mf of manifests) {
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const group = (spec.assetAtlasGroup || {})[m.id] || groups[m.tier];
  if (!group) continue; // 底图 / 遮罩 / 立绘 / 水面贴图 不进图集
  if (opt.groups && !opt.groups.includes(group)) continue;
  const dir = path.dirname(mf);
  for (const fr of framesOf(m)) {
    const full = path.join(dir, fr.file);
    if (!fs.existsSync(full)) {
      console.error(`跳过：${full} 不存在`);
      continue;
    }
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group).push({
      name: fr.file.replace(/\.png$/, ''),
      full,
      asset: m.id,
      tier: m.tier,
      action: fr.action,
      index: fr.index,
    });
  }
}

fs.mkdirSync(opt.out, { recursive: true });
let failed = false;

/**
 * 货架式装箱，超出 maxH 时自动开新分片。
 * 返回 { shards: [{ placed, usedW, usedH }] } 或 { error }。
 */
function shelfPack(frames, atlasW, maxH, gap) {
  const shards = [];
  let cur = { placed: [], x: 0, y: 0, rowH: 0 };
  const close = () => {
    if (!cur.placed.length) return;
    shards.push({
      placed: cur.placed,
      usedW: cur.placed.reduce((s, f) => Math.max(s, f.x + f.w), 0),
      usedH: cur.placed.reduce((s, f) => Math.max(s, f.y + f.h), 0),
    });
    cur = { placed: [], x: 0, y: 0, rowH: 0 };
  };
  for (const f of frames) {
    const { width: w, height: h } = f.img;
    if (w > atlasW) return { error: `帧 ${f.name} 宽 ${w} 超过图集宽 ${atlasW}` };
    if (h > maxH) return { error: `帧 ${f.name} 高 ${h} 超过图集高 ${maxH}` };
    if (cur.x + w > atlasW) {
      cur.x = 0;
      cur.y += cur.rowH + gap;
      cur.rowH = 0;
    }
    if (cur.y + h > maxH) close();
    cur.placed.push({ name: f.name, x: cur.x, y: cur.y, w, h, img: f.img });
    cur.x += w + gap;
    cur.rowH = Math.max(cur.rowH, h);
  }
  close();
  return { shards };
}

const written = [];

for (const [group, frames] of [...byGroup.entries()].sort()) {
  const decoded = frames.map((f) => ({ ...f, img: decodePng(fs.readFileSync(f.full)) }));
  decoded.sort((a, b) => b.img.height - a.img.height || b.img.width - a.img.width || a.name.localeCompare(b.name));

  const totalW = decoded.reduce((s, f) => s + f.img.width + gap, 0);
  const atlasW = Math.min(maxW, totalW);
  const { shards, error } = shelfPack(decoded, atlasW, maxH, gap);
  if (error) {
    console.error(`✗ ${group}: ${error}`);
    failed = true;
    continue;
  }

  shards.forEach((shard, i) => {
    const name = shards.length === 1 ? group : `${group}_${String.fromCharCode(97 + i)}`;
    const { placed, usedW, usedH } = shard;
    const data = new Uint8Array(usedW * usedH * 4);
    for (const f of placed) {
      const src = f.img.data;
      for (let row = 0; row < f.h; row++) {
        const from = row * f.w * 4;
        const to = ((f.y + row) * usedW + f.x) * 4;
        data.set(src.subarray(from, from + f.w * 4), to);
      }
    }
    const png = path.join(opt.out, `${name}.png`);
    const json = path.join(opt.out, `${name}.atlas.json`);
    fs.writeFileSync(png, encodePng({ width: usedW, height: usedH, data }));
    fs.writeFileSync(
      json,
      JSON.stringify(
        {
          image: `${name}.png`,
          size: [usedW, usedH],
          frames: placed.map((f) => ({ name: f.name, x: f.x, y: f.y, w: f.w, h: f.h })),
        },
        null,
        2,
      ) + '\n',
    );
    written.push(name);
    const kb = (fs.statSync(png).size / 1024).toFixed(0);
    console.log(`✓ ${name}: ${placed.length} 帧 → ${usedW}×${usedH}，${kb}KB`);
  });
}

// 清理交付层里已经不存在的旧图集（分组调整后残留的文件不进包体）
const keep = new Set(written.flatMap((n) => [`${n}.png`, `${n}.atlas.json`]));
for (const f of fs.readdirSync(opt.out)) {
  if ((f.endsWith('.png') || f.endsWith('.atlas.json')) && !keep.has(f)) {
    fs.rmSync(path.join(opt.out, f));
    console.log(`清理旧图集: ${f}`);
  }
}

process.exit(failed ? 1 : 0);
