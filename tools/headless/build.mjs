#!/usr/bin/env node
// 无头入口（工作流 A11）：把零 cc 依赖的 core / data / domain 编成 CommonJS，在 Node 里直接跑。
//
// 为什么能这么干：硬约束 R1 —— domain/** 禁止 import 'cc'。所以领域层不需要引擎，
// 数值模拟、单测、回归都能秒级跑完（方案 5.4「本项目最重要的工程资产」）。
//
// 编译器用 Cocos Creator 自带的 typescript（不装任何第三方依赖）。
//
// 用法:
//   node tools/headless/build.mjs            # 只编译
//   node tools/headless/build.mjs --check    # 只做类型检查，不产出
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const outDir = path.join(root, '.tmp/headless');

const TSC_CANDIDATES = [
  process.env.XIYI_TSC,
  '/Applications/Cocos/Creator/3.8.8/CocosCreator.app/Contents/Resources/app.asar.unpacked/node_modules/typescript/bin/tsc',
].filter(Boolean);

function findTsc() {
  for (const p of TSC_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error('找不到 typescript：设 XIYI_TSC 指向 tsc，或确认 Cocos Creator 3.8.8 已安装');
}

const checkOnly = process.argv.includes('--check');
const tsc = findTsc();
const args = [tsc, '-p', path.join(here, 'tsconfig.json')];
if (checkOnly) args.push('--noEmit');

const r = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: root });
if (r.status !== 0) {
  console.error('✗ 领域层编译失败');
  process.exit(r.status ?? 1);
}

if (!checkOnly) {
  // 仓库根 package.json 是 "type": "module"，产物要按 CommonJS 解析
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n');
  console.log(`✓ 领域层已编译 → ${path.relative(root, outDir)}`);
}
