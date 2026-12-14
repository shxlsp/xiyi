// 第八包单测：受击音效组合配方覆盖 / 来源分类 / 反馈配置。
// 跑之前先 npm run headless:build。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));
const { resolveHitCategory } = lib('data/tables.js');

test('受击音效：每个主动技能都有分类配方，层参数合法', () => {
  const cfg = loadConfig();
  const core = cfg.get('core', 'core');
  const audio = core.audio;
  assert.ok(audio.hitRecipes.generic, '须有 generic 兜底配方');
  const actives = cfg.table('skill').filter((r) => r.kind === 'active');
  assert.ok(actives.length >= 17);
  for (const s of actives) {
    const cat = resolveHitCategory(audio, s.id);
    assert.notEqual(cat, 'generic', `主动技能 ${s.id} 应有专属受击音效分类`);
    assert.ok(audio.hitRecipes[cat].layers.length >= 2, `${cat} 应为多层组合`);
  }
  for (const cat of Object.keys(audio.hitRecipes)) {
    const r = audio.hitRecipes[cat];
    assert.ok(r.minInterval >= 0, cat);
    for (const l of r.layers) {
      assert.ok(l.kind === 'noise' || l.kind === 'tone', cat);
      assert.ok(l.gain > 0 && l.gain <= 1 && l.dur > 0, cat);
    }
  }
});

test('受击音效：来源分类解析（映射/类别名/兜底）', () => {
  const cfg = loadConfig();
  const audio = cfg.get('core', 'core').audio;
  assert.equal(resolveHitCategory(audio, 'chaolei'), 'thunder');
  assert.equal(resolveHitCategory(audio, 'duzaoyun'), 'poison');
  assert.equal(resolveHitCategory(audio, 'ningchao'), 'frost');
  assert.equal(resolveHitCategory(audio, 'frost'), 'frost');
  assert.equal(resolveHitCategory(audio, 'unknown_source'), 'generic');
  assert.equal(resolveHitCategory(null, 'chaolei'), 'generic');
});

test('受击动画反馈配置齐全且在合理范围', () => {
  const cfg = loadConfig();
  const fb = cfg.get('core', 'core').feedback;
  assert.ok(fb.hitAnimSec > 0 && fb.hitAnimSec <= 0.5);
  assert.ok(fb.hitAlpha > 0 && fb.hitAlpha < 1);
  assert.ok(fb.hitSquash > 0 && fb.hitKnockPx > 0);
  assert.ok(fb.hitBossMult > fb.hitEliteMult && fb.hitEliteMult > 1);
});
