#!/usr/bin/env node
// 把交付层 art/game 同步到 Cocos 工程的 assets/resources。
//
// 为什么是「同步」而不是软链：Cocos 的 asset-db 对软链支持不稳，且 assets 里的内容
// 会被导入器写 library/，需要真实文件。同步出来的目录是**可再生成的**，
// 所以它可以进 .gitignore（仓库只留 art/game 与本脚本），包体与仓库体积都受益。
//
// 用法:
//   node tools/sync-assets.mjs [--src art/game] [--dst game/assets/resources] [--clean] [--dry]
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const opt = { src: 'art/game', dst: 'game/assets/resources', clean: false, dry: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--src') opt.src = argv[++i];
    else if (a === '--dst') opt.dst = argv[++i];
    else if (a === '--clean') opt.clean = true;
    else if (a === '--dry') opt.dry = true;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/sync-assets.mjs [--src art/game] [--dst game/assets/resources] [--clean] [--dry]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const src = path.resolve(opt.src);
const dst = path.resolve(opt.dst);
if (!fs.existsSync(src)) {
  console.error(`✗ 源目录不存在: ${src}`);
  process.exit(2);
}

const SKIP = new Set(['.DS_Store', 'Thumbs.db']);
/** 目标目录里这些前缀下的文件不是美术产物，--clean 不删（配置表手写，不能被同步覆盖掉） */
const KEEP_PREFIX = ['data/'];
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else files.push(path.relative(src, full).split(path.sep).join('/'));
  }
})(src);

// 源里没有、但目标里有的文件（--clean 时删掉）
const existing = new Set();
if (fs.existsSync(dst)) {
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (!e.name.endsWith('.meta')) existing.add(path.relative(dst, full).split(path.sep).join('/'));
    }
  })(dst);
}

let copied = 0;
let skipped = 0;
let bytes = 0;
for (const rel of files) {
  const from = path.join(src, rel);
  const to = path.join(dst, rel);
  const st = fs.statSync(from);
  bytes += st.size;
  if (fs.existsSync(to) && fs.statSync(to).size === st.size && fs.statSync(to).mtimeMs >= st.mtimeMs) {
    skipped++;
    continue;
  }
  if (!opt.dry) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  copied++;
}

let removed = 0;
if (opt.clean) {
  for (const rel of existing) {
    if (files.includes(rel)) continue;
    if (KEEP_PREFIX.some((p) => rel.startsWith(p))) continue;
    if (!opt.dry) fs.rmSync(path.join(dst, rel), { force: true });
    removed++;
  }
}

const mb = (bytes / 1024 / 1024).toFixed(1);
console.log(`✓ ${opt.dry ? '[dry] ' : ''}同步 ${files.length} 个文件（${mb}MB）→ ${path.relative(process.cwd(), dst)}`);
console.log(`  复制 ${copied} · 未变跳过 ${skipped}${opt.clean ? ` · 清理 ${removed}` : ''}`);
console.log('  下一步: node tools/cocos-meta.mjs --project game --force');
