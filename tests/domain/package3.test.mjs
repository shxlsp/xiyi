// 第三包单测：相机缩放刷怪环、篝火熄灭 CD 状态机（2026-12-11）。
// 跑之前先 npm run headless:build。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));

const { World } = lib('domain/battle/World.js');

const STEP = 1 / 30;

function fresh(seed = 7, runId = 'layer1', playerId = 'axi') {
  const cfg = loadConfig();
  const w = new World(cfg, seed, runId, playerId);
  w.spawnTimer = 1e9; // 关掉自动刷怪
  return { cfg, world: w };
}

function run(w, sec) {
  const steps = Math.round(sec / STEP);
  for (let i = 0; i < steps; i++) {
    if (w.pendingChoice) w.autoChoose();
    w.step(STEP);
  }
}

// ───────── 相机缩放 ─────────

test('相机缩放：cameraZoom 配置合法，刷怪环按 zoom 收缩且仍在可见区外', () => {
  const { cfg, world: w } = fresh();
  const wc = cfg.get('core', 'core').world;
  assert.ok(wc.cameraZoom >= 0.5 && wc.cameraZoom <= 3, 'cameraZoom 应在 0.5~3');
  const viewHalfW = wc.viewHalfW / wc.cameraZoom;
  const viewHalfH = wc.viewHalfH / wc.cameraZoom;
  for (let i = 0; i < 40; i++) {
    const e = w.spawnEnemy('chaochong');
    assert.ok(e, '应刷出敌人');
    const dx = Math.abs(e.x - w.player.x);
    const dy = Math.abs(e.y - w.player.y);
    assert.ok(dx > viewHalfW || dy > viewHalfH, `敌人应在缩放后可见区外 (${e.x},${e.y})`);
    // 刷怪环不应远到旧口径之外：周界采样点距玩家 ≤ 对角线 + margin
    const maxDist = Math.hypot(viewHalfW + wc.spawnMargin, viewHalfH + wc.spawnMargin) + 1;
    assert.ok(Math.hypot(dx, dy) <= maxDist, '刷怪点不应超出缩放后周界');
    w.kill(e);
  }
});

// ───────── 篝火 CD 状态机 ─────────

test('篝火：预算耗尽熄灭发事件，CD 内不回血，CD 结束复燃恢复预算', () => {
  const { cfg, world: w } = fresh();
  const heal = cfg.get('core', 'core').heal;
  const p = w.player;
  const f = w.campfires[0];
  const events = [];
  w.events.on('CampfireOut', (ev) => events.push(['out', ev.id, ev.cdSec]));
  w.events.on('CampfireRelight', (ev) => events.push(['relight', ev.id]));

  // 把预算压到一口，站进去烤到熄灭
  p.x = f.x; p.y = f.y; p.hp = 20;
  f.budget = 1;
  run(w, 1);
  assert.equal(f.state, 'out', '预算耗尽应熄灭');
  assert.ok(f.cdT > 0 && f.cdT <= heal.campfireCdSec, '熄灭应进入 CD');
  assert.deepEqual(events[0], ['out', f.id, heal.campfireCdSec], '应发 CampfireOut 事件');

  // CD 内站圈不回血
  const before = w.stats.healBySource.campfire || 0;
  p.hp = 20;
  run(w, 2);
  assert.equal(w.stats.healBySource.campfire || 0, before, 'CD 内篝火不应回血');
  assert.equal(f.state, 'out');

  // CD 走完复燃：预算恢复满额，事件发出（先挪开玩家，避免复燃瞬间被站圈回血消耗预算）
  p.x = 0; p.y = 0;
  f.cdT = STEP;
  run(w, 0.2);
  assert.equal(f.state, 'burning', 'CD 结束应复燃');
  assert.equal(f.budget, f.maxBudget, '复燃应恢复满预算');
  assert.deepEqual(events[1], ['relight', f.id], '应发 CampfireRelight 事件');

  // 复燃后能继续回血
  p.x = f.x; p.y = f.y; p.hp = 20;
  const before2 = w.stats.healBySource.campfire || 0;
  run(w, 1);
  assert.ok((w.stats.healBySource.campfire || 0) > before2, '复燃后应能回血');
});

test('篝火：涨潮回血倍率仍生效（CD 改造不破坏联动）', () => {
  const { world: w } = fresh();
  const p = w.player;
  const f = w.campfires[0];
  p.x = f.x; p.y = f.y; p.hp = 20;
  run(w, 2);
  const normal = w.stats.healBySource.campfire || 0;
  assert.ok(normal > 0);

  const { world: w2 } = fresh();
  const p2 = w2.player;
  const f2 = w2.campfires[0];
  w2.tide.state = 'high';
  p2.x = f2.x; p2.y = f2.y; p2.hp = 20;
  run(w2, 2);
  const high = w2.stats.healBySource.campfire || 0;
  assert.ok(high > 0 && high < normal, `涨潮回血应低于平潮 (${high} < ${normal})`);
});
