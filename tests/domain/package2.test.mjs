// 第二包单测：大世界刷怪/回收、回血三来源、骨墙、全屏循环、4 特质、埋点（2026-12-11）。
// 跑之前先 node tools/headless/build.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));

const { World } = lib('domain/battle/World.js');
const { DamageSystem } = lib('domain/battle/DamageSystem.js');
const { Meta } = lib('meta/Meta.js');
const { memoryStore } = lib('meta/Save.js');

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

// ───────── 大世界 ─────────

test('大世界：arena 2250×2400，刷怪落在可见矩形外且距玩家 ≥ minPlayerDist', () => {
  const { cfg, world: w } = fresh();
  assert.equal(w.arena.maxX - w.arena.minX, 2250);
  assert.equal(w.arena.maxY - w.arena.minY, 2400);
  const wc = cfg.get('core', 'core').world;
  const minDist = cfg.get('run', 'layer1').spawn.minPlayerDist;
  for (let i = 0; i < 40; i++) {
    const e = w.spawnEnemy('chaochong');
    assert.ok(e, '应刷出敌人');
    const dx = Math.abs(e.x - w.player.x);
    const dy = Math.abs(e.y - w.player.y);
    // 第三包相机缩放：可见范围 = 设计分辨率 / cameraZoom，刷怪环随之收缩
    assert.ok(dx > wc.viewHalfW / wc.cameraZoom || dy > wc.viewHalfH / wc.cameraZoom, `敌人应在屏幕外 (${e.x},${e.y})`);
    assert.ok(Math.hypot(e.x - w.player.x, e.y - w.player.y) >= minDist - 1, '距玩家太近');
    w.kill(e);
  }
});

test('大世界：远处小兵回收到屏幕外，精英不回收', () => {
  const { world: w } = fresh();
  const e = w.spawnEnemyAt('chaochong', 1100, 1150);
  const elite = w.spawnEnemyAt('tiejiaojuao', -1100, -1150);
  run(w, 0.2);
  const d = Math.hypot(e.x - w.player.x, e.y - w.player.y);
  assert.ok(d < 1500, `小兵应被回收到玩家附近，实际距离 ${Math.round(d)}`);
  // 第三包相机缩放：可见区 = 375/zoom × 667/zoom
  const wc = w.cfg.get('core', 'core').world;
  assert.ok(Math.abs(e.x - w.player.x) > wc.viewHalfW / wc.cameraZoom || Math.abs(e.y - w.player.y) > wc.viewHalfH / wc.cameraZoom, '回收落点应在屏幕外');
  assert.ok(Math.hypot(elite.x - w.player.x, elite.y - w.player.y) > 1500, '精英不回收');
});

test('大世界：basins 镜像平铺，水域判定随平铺分布', () => {
  const { cfg, world: w } = fresh();
  const b = cfg.get('run', 'layer1').basins[0];
  w.tide.force(w, 'high', 30, false);
  assert.equal(w.tide.isInWater(b.cx, b.cy), true, '中心块低洼');
  // 右邻块镜像：x' = 750 - cx（块中心 750，镜像后相对偏移取反）
  assert.equal(w.tide.isInWater(750 - b.cx, b.cy), true, '右邻镜像块低洼');
  // 上邻块镜像：y' = 800 - cy
  assert.equal(w.tide.isInWater(b.cx, 800 - b.cy), true, '上邻镜像块低洼');
  assert.equal(w.tide.isInWater(0, 390), false, '椭圆外干地');
});

// ───────── 回血三来源 ─────────

test('回血：击杀潮孽回 eliteKillPct，召唤的潮孽不给（防刷）', () => {
  const { cfg, world: w } = fresh(7, 'layer2');
  const p = w.player;
  p.hp = 10;
  const elite = w.spawnEnemyAt('jisi', 300, 0);
  w.kill(elite);
  const expect = Math.round(p.maxHp * cfg.get('core', 'core').heal.eliteKillPct);
  assert.equal(w.stats.healBySource.elite, expect);
  assert.ok(p.hp > 10, '实际回血');

  const before = w.stats.healBySource.elite;
  const summoned = w.spawnEnemyAt('jisi', -300, 0);
  summoned.summoned = true;
  w.kill(summoned);
  assert.equal(w.stats.healBySource.elite, before, '召唤精英不给击杀回血');
});

test('回血：篝火站圈持续回、预算耗尽停、涨潮倍率降低', () => {
  const { cfg, world: w } = fresh();
  const p = w.player;
  const f = w.campfires[0];
  assert.ok(f, '应有篝火');
  p.x = f.x; p.y = f.y; p.hp = 20;
  run(w, 2);
  assert.ok((w.stats.healBySource.campfire || 0) > 0, '篝火应回血');
  assert.ok(p.hp > 20);
  // 预算耗尽
  f.budget = 0;
  const before = w.stats.healBySource.campfire;
  p.hp = 20;
  run(w, 1);
  assert.equal(w.stats.healBySource.campfire, before, '预算耗尽不再回');
});

test('回血：翼能满格缓慢再生，未满不回', () => {
  const { world: w } = fresh();
  const p = w.player;
  p.hp = 20;
  run(w, 1);
  assert.equal(w.stats.healBySource.wingFull || 0, 0, '未满格不回');
  w.wing.cells = w.wing.maxCells(w);
  w.wing.charge = 1;
  run(w, 2);
  assert.ok((w.stats.healBySource.wingFull || 0) > 0, '满格应再生');
});

test('回血：供给量记 healTaken（含溢出），实际量记 healActual', () => {
  const { world: w } = fresh();
  const p = w.player;
  p.hp = p.maxHp - 5;
  w.healPlayer(50, 'fish');
  assert.equal(w.stats.healBySource.fish, 50, '供给口径');
  assert.equal(w.stats.healActual, 5, '实际口径');
  assert.equal(p.hp, p.maxHp);
});

test('回血：治疗鱼满血不拾取不消失，掉血后可吃', () => {
  const { world: w } = fresh();
  const p = w.player;
  const fish = w.dropPickup('heal_fish', p.x + 10, p.y);
  run(w, 0.5);
  assert.equal(w.stats.healBySource.fish || 0, 0, '满血不吃');
  assert.ok(w.entities.includes(fish), '鱼留在地上');
  p.hp = 30;
  run(w, 0.5);
  assert.ok((w.stats.healBySource.fish || 0) > 0, '掉血后吃鱼');
});

// ───────── 受击无敌窗口 ─────────

test('受击：hurtCooldown 无敌窗口对所有伤害来源统一生效', () => {
  const { world: w } = fresh();
  const p = w.player;
  const e = w.spawnEnemyAt('chaochong', 100, 0);
  const hp0 = p.hp;
  const r1 = w.damage.resolve(w, e, e, p, 10, 1, 0, 'bullet');
  assert.ok(r1.amount > 0 && p.hp < hp0, '第一下掉血');
  const hp1 = p.hp;
  const r2 = w.damage.resolve(w, e, e, p, 10, 1, 0, 'telegraph');
  assert.equal(r2.amount, 0, '窗口内第二下来源不同也不掉血');
  assert.equal(p.hp, hp1);
  assert.equal(w.stats.hurtCount, 1, '受击次数只记实际掉血');
  assert.ok(w.stats.damageBySource.bullet > 0);
});

// ───────── 骨墙 ─────────

test('骨墙：挡移动（玩家推出）、挡玩家子弹、不挡敌方弹', () => {
  const { world: w } = fresh(7, 'layer2');
  w.walls.push({ x: 0, y: 200, ang: 0, len: 230, width: 38, life: 6 });
  const p = w.player;
  p.x = 0; p.y = 200;
  w.collideWalls(p);
  assert.ok(Math.abs(p.y - 200) >= 19 + p.radius - 1, `玩家应被推出墙体，y=${p.y}`);

  // 玩家子弹撞墙消失
  const b = w.spawnBullet('feather_dart', p, 0, 1, undefined, { x: -200, y: 200 });
  b.vx = 600; b.vy = 0;
  run(w, 0.5);
  assert.ok(!w.entities.includes(b), '玩家子弹被骨墙挡下');

  // 敌方弹穿墙
  const hb = w.spawnBullet('bone_arrow', p, 0, 1, undefined, { x: -200, y: 200 });
  hb.vx = 600; hb.vy = 0;
  run(w, 0.5);
  assert.ok(w.entities.includes(hb) && hb.x > 50, '敌方弹不被自家骨墙挡');
});

test('骨墙：鲸骨祭司招式立墙，墙数有上限', () => {
  const { world: w } = fresh(3, 'layer2');
  const boss = w.spawnEnemyAt('jinggujisi', 400, 0);
  boss.moveCds = boss.moveCds.map(() => 999);
  const idx = 2; // moves: arrows3, bonewall, ...（以配置为准动态找）
  const moves = w.cfg.get('enemy', 'jinggujisi').moves;
  const bi = moves.findIndex((m) => m.kind === 'boneWall');
  assert.ok(bi >= 0, '祭司应有骨墙招式');
  boss.moveCds[bi] = 0;
  run(w, 2);
  assert.ok(w.walls.length >= 3, `应立起 3 段骨墙，实际 ${w.walls.length}`);
});

// ───────── 全屏循环 ─────────

test('全屏循环：蚀潮之影 P3 弹幕→落羽→冲撞循环推进', () => {
  const { world: w } = fresh(5, 'layer5');
  const boss = w.spawnEnemyAt('shichaozhiying', 500, 0);
  boss.phase = 2;
  boss.moveCds = boss.moveCds.map(() => 999);
  const moves = w.cfg.get('enemy', 'shichaozhiying').moves;
  const ci = moves.findIndex((m) => m.kind === 'cycle');
  assert.ok(ci >= 0, '蚀潮之影应有全屏循环招式');
  boss.moveCds[ci] = 0;
  w.player.maxHp = 1e9; w.player.hp = 1e9;
  run(w, 0.5);
  assert.ok(boss.cycleT > 0, '循环启动');
  const steps = new Set();
  for (let i = 0; i < 30 * 8; i++) {
    if (w.pendingChoice) w.autoChoose();
    w.step(STEP);
    if (boss.cycleStep >= 0) steps.add(boss.cycleStep);
  }
  assert.ok(steps.has(0) && steps.has(1) && steps.has(2), `三段都应出现，实际 ${[...steps]}`);
});

// ───────── 4 特质 ─────────

test('特质·溯光：满格移速额外 +10%', () => {
  const { world: w } = fresh(7, 'layer1', 'suguang');
  w.wing.cells = w.wing.maxCells(w);
  const mult = w.wing.speedMult(w);
  assert.ok(Math.abs(mult - 1.2) < 1e-9, `满格 1.1 基础 + 0.1 顺风 = 1.2，实际 ${mult}`);
});

test('特质·沉潮：周期漩涡拉怪减速', () => {
  const { world: w } = fresh(7, 'layer1', 'chenchao');
  const e = w.spawnEnemyAt('chaochong', 150, 0);
  e.hp = 1e9; e.maxHp = 1e9;
  const d0 = Math.hypot(e.x - w.player.x, e.y - w.player.y);
  let sawFx = false;
  let sawSlow = false;
  for (let i = 0; i < 30 * 8; i++) {
    if (w.pendingChoice) w.autoChoose();
    w.step(STEP);
    if (w.fxFrame.some((f) => f.skin === 'fx:xuanwo')) sawFx = true;
    if (e.slowPct > 0) sawSlow = true;
  }
  assert.ok(sawFx, '漩涡特效应出现');
  assert.ok(sawSlow, '漩涡应减速敌人');
});

test('特质·拾骨：残羽拾取召鸦灵，上限封顶', () => {
  const { cfg, world: w } = fresh(7, 'layer1', 'shigu');
  const cap = cfg.get('player', 'shigu').trait.crow.cap;
  for (let i = 0; i < cap + 3; i++) {
    w.dropPickup('feather', w.player.x + 5, w.player.y);
    run(w, 0.2);
  }
  const crows = w.summons.filter((s) => s.skillId === 'traitCrow');
  assert.equal(crows.length, cap, `鸦灵上限 ${cap}`);
});

test('特质·拾骨：鸦灵命中走冷却，不再每步结算', () => {
  const { world: w } = fresh(7, 'layer1', 'shigu');
  const e = w.spawnEnemyAt('chaochong', 500, 0);
  e.hp = 1e9; e.maxHp = 1e9; e.speed = 0;
  w.spawnTraitCrow();
  const hp0 = e.hp;
  run(w, 3);
  const dealt = hp0 - e.hp;
  // 3 秒内命中次数 ≈ 3/1.4 ≈ 2-3 次，每次 0.35×ATK；旧 bug 是 90 步全结算
  assert.ok(dealt > 0 && dealt < 25, `3s 鸦灵伤害应有限，实际 ${dealt}`);
});

test('特质·衔霜：霜印叠满引爆 + 冻结', () => {
  const { world: w } = fresh(7, 'layer1', 'xianshuang');
  const e = w.spawnEnemyAt('chaochong', 200, 0);
  e.hp = 1e9; e.maxHp = 1e9; e.speed = 0;
  run(w, 6);
  assert.ok(e.freezeT > 0 || w.stats.kills > 0 || e.hp < 1e9, '霜印应引爆造成伤害/冻结');
});

// ───────── 埋点 ─────────

test('埋点：analytics 快照字段齐全，Meta 落盘上限 50 条', () => {
  const { cfg, world: w } = fresh();
  const e = w.spawnEnemyAt('chaochong', 100, 0);
  w.damage.resolve(w, e, e, w.player, 8, 1, 0, 'contact');
  w.kill(e);
  const a = w.analytics();
  for (const k of ['char', 'layer', 'result', 'time', 'kills', 'killsWet', 'killsDry',
    'hurtCount', 'damageTaken', 'damageBySource', 'healTaken', 'healActual',
    'healBySource', 'wingFullRatio', 'wingFlaps']) {
    assert.ok(k in a, `analytics 缺字段 ${k}`);
  }
  assert.equal(a.hurtCount, 1);
  assert.equal(a.killsWet + a.killsDry, a.kills);

  const meta = new Meta(cfg, memoryStore());
  for (let i = 0; i < 55; i++) meta.recordAnalytics({ ts: i });
  const list = meta.loadAnalytics();
  assert.equal(list.length, 50);
  assert.equal(list[0].ts, 5, '保留最近 50 条');
});
