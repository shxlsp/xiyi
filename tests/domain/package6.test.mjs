// 第六包单测：每日任务 / 成就扩展（kills/runs 条件）。
// 跑之前先 npm run headless:build。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));
const { Meta } = lib('meta/Meta.js');
const { memoryStore } = lib('meta/Save.js');

function freshMeta() {
  const cfg = loadConfig();
  const meta = new Meta(cfg, memoryStore());
  meta.rollDaily('2026-12-14');
  return { cfg, meta };
}

test('每日任务：结算累计进度，达成可领且只领一次', () => {
  const { cfg, meta } = freshMeta();
  const run = cfg.table('run')[0];
  const before = meta.data.coins;
  meta.settle(run, { kills: 120, cleared: true, time: 60 });
  const rows = cfg.table('daily');
  assert.equal(rows.length, 3);
  for (const row of rows) assert.ok(meta.dailyProgress(row) >= row.target, row.id);
  assert.equal(meta.claimDaily('daily_run1').ok, true);
  assert.equal(meta.claimDaily('daily_run1').ok, false, '重复领取应拒绝');
  assert.ok(meta.data.coins > before);
  const tickets = meta.data.tickets;
  assert.equal(meta.claimDaily('daily_clear1').ok, true);
  assert.equal(meta.data.tickets, tickets + 1);
});

test('每日任务：未达成不可领，跨天清零', () => {
  const { meta } = freshMeta();
  assert.equal(meta.claimDaily('daily_kill100').ok, false);
  const run = meta.cfg.table('run')[0];
  meta.settle(run, { kills: 10, cleared: false, time: 30 });
  assert.equal(meta.data.daily.tasks.kills, 10);
  meta.rollDaily('2026-12-15');
  assert.equal(meta.data.daily.tasks.kills, 0);
  assert.equal(meta.data.daily.claimed.length, 0);
});

test('成就扩展：runs/kills/clear 条件结算判定且不重复发奖', () => {
  const { cfg, meta } = freshMeta();
  const run = cfg.table('run')[0];
  const r1 = meta.settle(run, { kills: 100, cleared: true, time: 60 });
  assert.ok(r1.achievements.includes('churumang'));
  assert.ok(r1.achievements.includes('baizhan'));
  assert.ok(r1.achievements.includes('pocengzhe'));
  assert.ok(r1.crystal >= 50);
  const r2 = meta.settle(run, { kills: 100, cleared: true, time: 60 });
  assert.equal(r2.achievements.length, 0, '已达成成就不再重复判定');
});
