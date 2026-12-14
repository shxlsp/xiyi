// 潮汐 / 翼能 / 稀有保底单测（GDD 4.5 / 4.6 / 7.3）。跑之前先 node tools/headless/build.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));

const { World } = lib('domain/battle/World.js');
const { ConfigError } = lib('data/ConfigError.js');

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

// ───────── 潮汐状态机 ─────────

test('潮汐：开局退潮，按 low→mid→high→mid→low 循环，切换前 3s 预警', () => {
  const { cfg, world: w } = fresh();
  const cyc = cfg.get('run', 'layer1').tideCycle;
  assert.equal(w.tide.state, 'low');
  w.player.maxHp = 1e9; w.player.hp = 1e9; // 潮孽到点会刷，别被打死中断循环
  const warns = [];
  const changes = [];
  w.events.on('TideWarn', (e) => warns.push(e));
  w.events.on('TideChanged', (e) => changes.push(e.to));
  run(w, cyc.low + cyc.mid + cyc.high + cyc.mid + 1);
  assert.deepEqual(changes, ['mid', 'high', 'mid', 'low']);
  assert.equal(warns.length, 4);
  assert.equal(warns[0].to, 'mid');
  assert.equal(warns[0].warnTime, 3);
});

test('潮汐：水域只在涨潮 + 低洼椭圆内成立', () => {
  const { cfg, world: w } = fresh();
  const b = cfg.get('run', 'layer1').basins[0];
  assert.equal(w.tide.isInWater(b.cx, b.cy), false, '退潮低洼是干的');
  w.tide.force(w, 'high', 20, false);
  assert.equal(w.tide.isInWater(b.cx, b.cy), true, '涨潮低洼注水');
  assert.equal(w.tide.isInWater(0, 390), false, '椭圆外不是水域');
});

test('潮汐修正器：三态移速 / 技能 / 雷系水中（GDD 4.5.2）', () => {
  const { cfg, world: w } = fresh();
  const p = w.player;
  const b = cfg.get('run', 'layer1').basins[0];
  const e = w.spawnEnemyAt('chaochong', b.cx, b.cy);
  assert.ok(Math.abs(w.tide.playerSpeedMult(p) - 1.1) < 1e-9, '退潮玩家 +10%');
  assert.ok(Math.abs(w.tide.enemySpeedMult(e) - 0.9) < 1e-9, '退潮怪 −10%');
  assert.ok(Math.abs(w.tide.tideSkillRangeMult() - 0.8) < 1e-9, '退潮水域技能范围 −20%');
  w.tide.force(w, 'high', 20, false);
  p.x = b.cx; p.y = b.cy;
  assert.ok(Math.abs(w.tide.playerSpeedMult(p) - 0.8) < 1e-9, '涨潮水中玩家 −20%');
  assert.ok(Math.abs(w.tide.enemySpeedMult(e) - 1.2) < 1e-9, '涨潮水中怪 +20%');
  assert.ok(Math.abs(w.tide.tideSkillDmgMult() - 1.3) < 1e-9, '涨潮潮系伤害 +30%');
  assert.ok(Math.abs(w.tide.thunderWetMult(e) - 1.2) < 1e-9, '雷系命中水中 +20%');
  assert.ok(Math.abs(w.tide.poolRangeMult() - 1.7) < 1e-9, '潮池涨潮范围 +70%（20+50）');
  assert.ok(Math.abs(w.tide.surgeCdMult() - 0.5) < 1e-9, '涨落潮涌冷却减半');
});

test('潮汐：涨潮水中潮生怪每秒回 1% 最大生命', () => {
  const { cfg, world: w } = fresh();
  const b = cfg.get('run', 'layer1').basins[0];
  const e = w.spawnEnemyAt('chaochong', b.cx, b.cy);
  e.maxHp = 100000; // 防被自动武器打死
  e.hp = e.maxHp * 0.5;
  w.tide.force(w, 'high', 20, false);
  const before = e.hp;
  run(w, 2);
  assert.ok(e.hp > before, `水中应回血 ${before} → ${e.hp}`);
});

test('召雾/掀潮：强制涨潮与全场水域，冷却 25s 内不能再强制，结束回平潮', () => {
  const { world: w } = fresh();
  assert.equal(w.tide.force(w, 'high', 12, true), true);
  assert.equal(w.tide.state, 'high');
  assert.equal(w.tide.isInWater(0, 390), true, '掀潮全场水域');
  assert.equal(w.tide.force(w, 'high', 12, true), false, '冷却中拒绝');
  run(w, 13);
  assert.equal(w.tide.state, 'mid', '强制结束回平潮');
  assert.equal(w.tide.fullField, false);
});

test('配置：雾母水母有召雾、蚀潮之影有掀潮，冷却 ≥25s', () => {
  const cfg = loadConfig();
  const fog = cfg.get('enemy', 'wumushuimu').moves.find((m) => m.kind === 'tideForce');
  const raise = cfg.get('enemy', 'shichaozhiying').moves.find((m) => m.kind === 'tideField');
  assert.ok(fog && fog.dur === 20 && fog.cd >= 25);
  assert.ok(raise && raise.dur === 12 && raise.cd >= 25);
});

test('配置校验：潮汐修正超 ±30% / 缺 basins / 改潮位冷却过短都被拦', () => {
  let cfg = loadConfig();
  cfg.get('core', 'core').tide.playerSpeedLow = 0.5;
  assert.throws(() => cfg.validate(), (e) => e instanceof ConfigError && e.code === 'E_TIDE_MOD');

  cfg = loadConfig();
  cfg.get('run', 'layer1').basins = [];
  assert.throws(() => cfg.validate(), (e) => e instanceof ConfigError && e.code === 'E_BASINS');

  cfg = loadConfig();
  cfg.get('enemy', 'wumushuimu').moves.find((m) => m.kind === 'tideForce').cd = 10;
  assert.throws(() => cfg.validate(), (e) => e instanceof ConfigError && e.code === 'E_TIDE_FORCE_CD');
});

// ───────── 翼能 ─────────

test('翼能：移动 4s 充一格，静止 25% 速率，受击锁 1s 不充能', () => {
  const { world: w } = fresh();
  w.input.moveX = 1;
  run(w, 4.1);
  assert.equal(w.wing.cells, 1, '移动 4s 应充 1 格');
  w.input.moveX = 0;
  const c0 = w.wing.charge;
  run(w, 4);
  assert.ok(Math.abs(w.wing.charge - c0 - 1) < 0.1, '静止 4s 只充 1s 进度');
  w.wing.onHurt();
  const c1 = w.wing.charge;
  w.input.moveX = 1;
  run(w, 0.9);
  assert.equal(w.wing.charge, c1, '受击锁内不充能');
});

test('翼能：格上限 = 角色基础 + 丰羽，硬上限 5；满格移速 +10%', () => {
  const { world: w } = fresh(7, 'layer1', 'suguang');
  assert.equal(w.wing.maxCells(w), 3, '溯光基础 3 格');
  w.player.wingMax = 10;
  assert.equal(w.wing.maxCells(w), 5, '硬上限 5');
  w.wing.cells = 5;
  // 满格 +10%（GDD 4.6.1）+ 溯光【顺风】额外 +10%（GDD 5.4，第二包接入）
  assert.ok(Math.abs(w.wing.speedMult(w) - 1.2) < 1e-9);
});

test('振羽：受击消耗 1 格减伤 60%、击退敌人、0.4s 无敌、冷却 3s', () => {
  const { world: w } = fresh();
  const p = w.player;
  const e = w.spawnEnemyAt('chaochong', p.x + 60, p.y);
  w.wing.cells = 2;
  const hp0 = p.hp;
  const ex0 = e.x;
  w.damage.resolve(w, null, e, p, 50);
  const taken = hp0 - p.hp;
  assert.ok(taken > 0 && taken <= 22, `减伤后应掉约 20 血，实际 ${taken}`);
  assert.equal(w.wing.cells, 1);
  assert.ok(e.x > ex0 + 50, '敌人应被击退');
  assert.ok(p.invulnT > 0, '振羽后无敌');
  // 冷却内再受击不触发（先清无敌与受击窗口）
  p.invulnT = 0;
  p.hurtLock = 0;
  const hp1 = p.hp;
  w.damage.resolve(w, null, e, p, 50);
  assert.equal(w.wing.cells, 1, '冷却中不消耗格');
  assert.ok(hp1 - p.hp > taken, '冷却中吃满伤害');
});

test('振羽：无格时不减伤，emptyHits 埋点', () => {
  const { world: w } = fresh();
  const p = w.player;
  const e = w.spawnEnemyAt('chaochong', p.x + 60, p.y);
  w.wing.cells = 0;
  w.damage.resolve(w, null, e, p, 50);
  assert.equal(w.wing.emptyHits, 1);
});

// ───────── 稀有保底 ─────────

test('保底：offer(rare) 任意种子至少一张稀有以上（属性卡不算）', () => {
  const rank = { common: 0, rare: 1, epic: 2, legend: 3 };
  for (let seed = 1; seed <= 40; seed++) {
    const { world: w } = fresh(seed);
    const cards = w.skills.offer('rare');
    assert.ok(cards.some((c) => c.kind !== 'stat' && rank[c.rarity] >= 1),
      `seed ${seed} 卡组无稀有以上: ${cards.map((c) => c.id + '/' + c.rarity).join(',')}`);
  }
});

test('保底：潮孽死亡排保底卡组，刷新后仍保底', () => {
  const { cfg, world: w } = fresh(3, 'layer3');
  const eliteId = cfg.get('run', 'layer3').elites[0].id;
  const e = w.spawnEnemyAt(eliteId, 200, 0);
  w.kill(e);
  assert.equal(w.pendingLevelUps, 1);
  w.step(STEP); // 发卡
  assert.ok(w.pendingChoice, '应挂起三选一');
  assert.equal(w.currentOfferMin, 'rare');
  const rank = { common: 0, rare: 1, epic: 2, legend: 3 };
  assert.ok(w.pendingChoice.some((c) => c.kind !== 'stat' && rank[c.rarity] >= 1));
  assert.equal(w.refresh(), true);
  assert.ok(w.pendingChoice.some((c) => c.kind !== 'stat' && rank[c.rarity] >= 1), '刷新后仍保底');
});

test('回归：振羽击杀敌人不能误杀玩家（结算递归污染）', () => {
  const { world: w } = fresh();
  const p = w.player;
  const e = w.spawnEnemyAt('chaochong', p.x + 60, p.y);
  e.hp = 1; // 振羽伤害足够击杀
  w.wing.cells = 1;
  const hp0 = p.hp;
  w.damage.resolve(w, null, e, p, 10);
  assert.equal(e.alive, false, '敌人应被振羽击杀');
  assert.equal(p.alive, true, '玩家不能被误杀');
  assert.ok(p.hp > hp0 - 10);
});
