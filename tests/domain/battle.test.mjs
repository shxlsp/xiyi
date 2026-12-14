// 领域层单测（方案 5.3 第一层）。跑之前先 node tools/headless/build.mjs。
//
//   npm test            # = 编译领域层 + node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));

const { World } = lib('domain/battle/World.js');
const { ConfigManager } = lib('data/ConfigManager.js');
const { ConfigError } = lib('data/ConfigError.js');
const { Random } = lib('core/Random.js');
const { EventBus } = lib('core/EventBus.js');
const { ObjectPool } = lib('core/ObjectPool.js');

const STEP = 1 / 30;

function freshWorld(seed = 7) {
  const cfg = loadConfig();
  const world = new World(cfg, seed, 'layer1');
  return { cfg, world };
}

/** 关掉自动刷怪，测试自己摆敌人 */
function noSpawn(world) {
  world.spawnTimer = 1e9;
}

// ───────── core ─────────

test('Random：同种子同序列，不同种子不同序列', () => {
  const a = new Random(1234);
  const b = new Random(1234);
  const c = new Random(4321);
  const seqA = [a.next(), a.next(), a.next()];
  const seqB = [b.next(), b.next(), b.next()];
  const seqC = [c.next(), c.next(), c.next()];
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const v of seqA) assert.ok(v >= 0 && v < 1);
});

test('Random.weighted：权重为 0 的项抽不到，权重和为 0 时回退第一项', () => {
  const r = new Random(9);
  const items = [{ id: 'a', weight: 0 }, { id: 'b', weight: 10 }];
  for (let i = 0; i < 50; i++) assert.equal(r.weighted(items).id, 'b');
  assert.equal(r.weighted([{ id: 'x', weight: 0 }, { id: 'y', weight: 0 }]).id, 'x');
});

test('EventBus：订阅 / 广播 / 取消', () => {
  const bus = new EventBus();
  const got = [];
  const off = bus.on('Hit', (p) => got.push(p.n));
  bus.emit('Hit', { n: 1 });
  off();
  bus.emit('Hit', { n: 2 });
  assert.deepEqual(got, [1]);
});

test('ObjectPool：预创建 + 复用 + 回收复位', () => {
  let created = 0;
  let resets = 0;
  const pool = new ObjectPool(() => ({ id: ++created, used: false }), (it) => { it.used = false; resets++; });
  pool.prewarm(3);
  assert.equal(created, 3);
  const a = pool.acquire();
  const b = pool.acquire();
  a.used = true;
  pool.release(a);
  assert.equal(resets, 1);
  assert.equal(a.used, false);
  const c = pool.acquire();
  assert.equal(c, a, '回收的对象应该被复用');
  assert.equal(created, 3);
  assert.deepEqual(pool.stats(), { free: 1, total: 3 });
  assert.ok(b);
});

// ───────── data ─────────

test('配置表：现网表全部通过校验', () => {
  const cfg = loadConfig();
  assert.ok(cfg.isValidated());
  assert.ok(cfg.table('enemy').length >= 3);
});

test('配置表：字段越界抛带错误码的 ConfigError', () => {
  const cfg = new ConfigManager();
  cfg.register('core', [{
    id: 'core', logicHz: 0, maxStepsPerFrame: 5, armorK: 60, minDamage: 1,
    backCos: 0.5, backMult: 1.5, exposedMult: 1.15,
    separationRadius: 24, separationWeight: 0.3, pickupFlySpeed: 620,
  }]);
  assert.throws(() => cfg.validate(), (e) => e instanceof ConfigError && e.code === 'E_FIELD_RANGE');
});

test('配置表：引用不存在的行会被拦住', () => {
  const cfg = loadConfig();
  const enemies = cfg.table('enemy').map((r) => ({ ...r, dropId: 'not_exist' }));
  cfg.register('enemy', enemies);
  assert.throws(() => cfg.validate(), (e) => e instanceof ConfigError && e.code === 'E_REF_MISSING');
});

test('配置表：主键重复会被拦住', () => {
  const cfg = loadConfig();
  const rows = cfg.table('bullet');
  cfg.register('bullet', [rows[0], { ...rows[0] }]);
  assert.throws(() => cfg.validate(), (e) => e instanceof ConfigError && e.code === 'E_PK_DUP');
});

// ───────── 战斗 ─────────

test('玩家：按输入移动，并被夹在战场边界内', () => {
  const { world } = freshWorld();
  noSpawn(world);
  const p = world.player;
  const row = world.cfg.get('player', p.refId);
  world.input.moveX = 1;
  world.input.moveY = 0;
  for (let i = 0; i < 30; i++) world.step(STEP);
  // 开局退潮：玩家移速 +10%（GDD 4.5.2）
  const expect = row.moveSpeed * 1.1;
  assert.ok(Math.abs(p.x - expect) < 1, `退潮 1 秒应移动 ${expect}px，实际 ${p.x}`);
  assert.equal(p.action, 'move');

  for (let i = 0; i < 300; i++) world.step(STEP);
  const a = world.arena;
  assert.ok(p.x <= a.maxX - p.radius + 0.001, '不能越过战场右边界');
  assert.ok(Math.abs(p.x - (a.maxX - p.radius)) < 0.001);

  world.input.moveX = 0;
  world.input.moveY = 0;
  world.step(STEP);
  assert.equal(p.action, 'idle');
});

test('刷怪：到点刷一批，且不超过同屏上限', () => {
  const { world } = freshWorld(11);
  const max = world.run.spawn.maxAlive;
  for (let i = 0; i < 30 * 20; i++) world.step(STEP);
  assert.ok(world.stats.spawned > 0, '20 秒内应该刷过怪');
  assert.ok(world.countAlive('enemy') <= max, `同屏 ${world.countAlive('enemy')} 超过上限 ${max}`);
});

test('战斗链路：开火 → 命中 → 击杀 → 掉落 → 拾取', () => {
  const { world } = freshWorld();
  noSpawn(world);
  const p = world.player;
  const e = world.spawnEnemy('chaochong');
  e.x = 120;
  e.y = 0;
  e.px = 120;
  e.py = 0;

  const seen = { dealt: 0, died: 0, picked: 0 };
  world.events.on('DamageDealt', (ev) => { if (ev.dstKind === 'enemy') seen.dealt++; });
  world.events.on('EntityDied', (ev) => { if (ev.kind === 'enemy') seen.died++; });
  world.events.on('PickupCollected', () => seen.picked++);

  for (let i = 0; i < 30 * 4; i++) world.step(STEP);

  assert.ok(world.stats.shots > 0, '应该开过火');
  assert.ok(world.stats.hits > 0, '子弹应该命中过');
  assert.ok(seen.dealt > 0);
  assert.equal(world.stats.kills, 1, '这只敌人应该被打死');
  assert.equal(seen.died, 1);
  assert.equal(world.stats.pickups, 1, '掉落的经验应该被捡到');
  assert.equal(seen.picked, 1);
  assert.equal(world.stats.xp, world.cfg.get('enemy', 'chaochong').xp);
});

test('伤害结算：背击 ×1.5、减伤按 armor/(armor+K)、暴击吃暴击率', () => {
  const { cfg, world } = freshWorld();
  noSpawn(world);
  const p = world.player;
  const cr = cfg.get('core', 'core');
  p.critRate = 0; // 关掉暴击（暴击率现在读实体，含天赋加成），单独验背击与减伤

  const e = world.spawnEnemy('dunang'); // armor 10
  e.x = 100; e.y = 0;
  e.facingX = 1; e.facingY = 0; // 背对玩家
  const bullet = world.spawnBullet('feather_dart', p, 0, 1);

  const expect = Math.max(cr.minDamage, Math.round(10 * cr.backMult * (1 - e.armor / (e.armor + cr.armorK))));
  const r = world.damage.resolve(world, p, bullet, e, 10);
  // resolve 返回的是复用对象（调用方必须立刻读完），先存下来再比
  const backAmount = r.amount;
  assert.equal(r.back, true);
  assert.equal(r.crit, false);
  assert.equal(backAmount, expect);
  assert.equal(e.hp, e.maxHp - expect);

  // 正面命中：没有背击
  e.facingX = -1; e.facingY = 0;
  const r2 = world.damage.resolve(world, p, bullet, e, 10);
  const frontAmount = r2.amount;
  assert.equal(r2.back, false);
  assert.ok(frontAmount < backAmount);

  // 暴击：必暴时伤害 × critMult
  p.critRate = 1;
  const r3 = world.damage.resolve(world, p, bullet, e, 10);
  assert.equal(r3.crit, true);
  assert.ok(r3.amount > frontAmount);
});

test('玩家受击：掉血并进入无敌窗口，窗口内不再掉血', () => {
  const { world } = freshWorld();
  noSpawn(world);
  const p = world.player;
  const e = world.spawnEnemy('chaochong');
  e.x = 10; e.y = 0; e.px = 10; e.py = 0;

  const hp0 = p.hp;
  world.step(STEP);
  const hp1 = p.hp;
  assert.ok(hp1 < hp0, '贴身应该掉血');
  assert.ok(p.hurtLock > 0, '应该进入无敌窗口');

  world.step(STEP);
  assert.equal(p.hp, hp1, '无敌窗口内不应再掉血');
});

test('升级：经验够了升级，属性按 level 表成长', () => {
  const { cfg, world } = freshWorld();
  noSpawn(world);
  const p = world.player;
  const row = cfg.get('level', '1');
  const atk0 = p.atk;
  const maxHp0 = p.maxHp;
  let ups = 0;
  world.events.on('LevelUp', () => ups++);
  world.addXp(row.xpNeed);
  assert.equal(world.stats.level, 2);
  assert.equal(ups, 1);
  assert.equal(p.atk, atk0 + row.atkAdd);
  assert.equal(p.maxHp, maxHp0 + row.maxHpAdd);
  assert.equal(world.stats.xp, 0);
});

test('确定性：同种子同输入 → 完全相同的结果', () => {
  const run = (seed) => {
    const { world } = freshWorld(seed);
    for (let i = 0; i < 30 * 15; i++) {
      const a = world.time * 1.2;
      world.input.moveX = Math.cos(a);
      world.input.moveY = Math.sin(a);
      world.step(STEP);
    }
    const p = world.player;
    return JSON.stringify({
      s: world.stats,
      px: p.x, py: p.y, hp: p.hp,
      n: world.entities.length,
      first: world.entities.slice(0, 5).map((e) => [e.id, e.kind, e.x, e.y, e.hp]),
    });
  };
  assert.equal(run(2024), run(2024));
  assert.notEqual(run(2024), run(2025));
});

test('单局：没配潮主的层撑到时长结束判胜利（timeout）', () => {
  const { world } = freshWorld();
  noSpawn(world);
  // 配了潮主的层不再按时间结束（见 elite-boss.test.mjs），这里把 boss 摘掉测旧口径
  world.run = Object.assign({}, world.run, { boss: undefined });
  world.run.duration = 1;
  for (let i = 0; i < 40; i++) world.step(STEP);
  assert.equal(world.ended, true);
  assert.equal(world.result, 'timeout');
});
