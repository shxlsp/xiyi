#!/usr/bin/env node
// 为 Cocos Creator 3.8.8 资产生成 .meta（脚本生成，uuid 由路径确定性派生）。
//
// 为什么需要：Cocos 的资产必须有 .meta 才有 uuid；uuid 被场景 / 预制体 / 代码引用。
// 「代码优先」路线要求美术管线产出的资产能直接进工程、CLI build 直接导入，不开编辑器 GUI。
// 本工具让同一路径永远得到同一个 uuid，重跑不会让已有引用失效。
//
// 用法:
//   node tools/cocos-meta.mjs --project cocos-probe            # 只补缺失的 meta
//   node tools/cocos-meta.mjs --project cocos-probe --force    # 全部重写（uuid 会变，慎用）
//   node tools/cocos-meta.mjs --project cocos-probe --list     # 只列出将要写什么
//   可选: --salt xiyi（uuid 盐，默认 xiyi）
import fs from 'node:fs';
import path from 'node:path';
import { detUuid, makeMeta, EXT_TO_IMPORTER } from './lib/cocos-uuid.mjs';

function parseArgs(argv) {
  const opt = { project: null, force: false, list: false, salt: 'xiyi' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project') opt.project = argv[++i];
    else if (a === '--salt') opt.salt = argv[++i];
    else if (a === '--force') opt.force = true;
    else if (a === '--list') opt.list = true;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/cocos-meta.mjs --project <工程目录> [--force] [--list] [--salt xiyi]');
      process.exit(0);
    }
  }
  if (!opt.project) {
    console.error('必须给 --project <工程目录>（其下要有 assets/）');
    process.exit(2);
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const assetsRoot = path.join(path.resolve(opt.project), 'assets');
if (!fs.existsSync(assetsRoot)) {
  console.error(`找不到 ${assetsRoot}`);
  process.exit(2);
}

const entries = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.endsWith('.meta')) continue;
    const full = path.join(dir, e.name);
    const rel = path.relative(assetsRoot, full).split(path.sep).join('/');
    if (e.isDirectory()) {
      entries.push({ full, rel, importer: 'directory' });
      walk(full);
    } else {
      const importer = EXT_TO_IMPORTER[path.extname(e.name).toLowerCase()];
      if (!importer) {
        console.warn(`! 跳过（未支持的扩展名）: ${rel}`);
        continue;
      }
      entries.push({ full, rel, importer, ext: path.extname(e.name).toLowerCase() });
    }
  }
})(assetsRoot);

let written = 0;
let kept = 0;
for (const it of entries) {
  const metaPath = `${it.full}.meta`;
  const exists = fs.existsSync(metaPath);
  if (exists && !opt.force) {
    kept++;
    continue;
  }
  const uuid = detUuid(it.rel, opt.salt);
  if (opt.list) {
    console.log(`${exists ? '覆盖' : '新建'} ${it.rel}.meta  [${it.importer}]  ${uuid}`);
    continue;
  }
  fs.writeFileSync(metaPath, JSON.stringify(makeMeta(it.importer, uuid, it.ext), null, 2) + '\n');
  // 场景：cc.Scene._id 必须等于 meta.uuid（已用 Cocos 自带 taxi 模板验证）
  if (it.importer === 'scene') {
    const scene = JSON.parse(fs.readFileSync(it.full, 'utf8'));
    const sc = scene.find((o) => o && o.__type__ === 'cc.Scene');
    if (sc) {
      sc._id = uuid;
      fs.writeFileSync(it.full, JSON.stringify(scene, null, 2) + '\n');
    } else {
      console.warn(`! ${it.rel} 里没找到 cc.Scene，_id 未同步`);
    }
  }
  written++;
}

if (opt.list) {
  console.log(`共 ${entries.length} 个资产（${entries.filter((e) => fs.existsSync(`${e.full}.meta`)).length} 个已有 meta）`);
} else {
  console.log(`✓ 写出 ${written} 个 meta，跳过 ${kept} 个已有 meta（${entries.length} 个资产）`);
  console.log(`  uuid 盐 = ${opt.salt}；同一相对路径永远得到同一个 uuid`);
}
