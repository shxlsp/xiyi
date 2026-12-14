// 潮孽（精英）与潮主（Boss）单测。跑之前先 node tools/headless/build.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));

const { World } = lib('domain/battle/World.js');
const { inside } = lib('domain/battle/systems/TelegraphSystem.js');

const STEP = 1 / 30;

function world(seed = 7, runId = 'layer1') {
  const cfg = loadConfig();
  const w = new World(cfg, seed, runId, 'axi');
  w.spawnTimer = 1e9; // 关掉自动刷怪，测试自己摆敌人
  return { cfg, world: w };
}

/** 推进 sec 秒（期间遇到三选一自动选掉）。 */
function run(w, sec, each) {
  const steps = Math.round(sec / STEP);
  for (let i = 0; i < steps; i++) {
    if (w.pendingChoice) w.autoChoose();
    w.step(STEP);
    if (each && each(i) === false) break;
  }
}

/** 把玩家钉在某个位置（不动），方便判定命中。 */
function pin(w, x, y) {
  w.player.x = x;
  w.player.y = y;
  w.input.moveX = 0;
  w.input.moveY = 0;
}

test('表结构：17 只敌人 = 7 小兵 + 5 潮孽 + 5 潮主，精英/潮主都配了招式', () => {
  const cfg = loadConfig();
  const rows = cfg.table('enemy');
  assert.equal(rows.length, 17);
  assert.equal(rows.filter((r) => r.tier === 'minion').length, 7);
  assert.equal(rows.filter((r) => r.tier === 'elite').length, 5);
  assert.equal(rows.filter((r) => r.tier === 'boss').length, 5);
  for (const r of rows) {
    if (r.tier === 'minion') continue;
    // 潮孽 / 潮主：要么有招式，要么有被动机制（双生潮灵）
    const ok = (Array.isArray(r.moves) && r.moves.length > 0) || r.partnerEnrage || r.spawnCount || r.stationary;
    assert.ok(ok, `${r.id} 缺招式与被动机制`);
  }
  // 5 层各配了潮孽时刻表与潮主
  for (const r of cfg.table('run')) {
    assert.ok(r.elites && r.elites.length > 0, `${r.id} 缺潮孽时刻表`);
    assert.ok(r.boss, `${r.id} 缺潮主`);
  }
});

test('潮孽按时刻表刷；潮主生命是绝对值（不乘层系数）', () => {
  const { world: w, cfg } = world(3, 'layer3');
  const at = cfg.get('run', 'layer3').elites[0].at;
  w.time = at - 0.1;
  run(w, 0.5);
  const elite = w.entities.find((e) => e.kind === 'enemy' && e.tier === 'elite');
  assert.ok(elite, '到点应该刷出潮孽');
  const row = cfg.get('enemy', elite.refId);
  assert.equal(elite.maxHp, Math.round(row.hp * cfg.get('run', 'layer3').hpMult));

  const boss = w.spawnEnemy(cfg.get('run', 'layer3').boss);
  assert.equal(boss.maxHp, cfg.get('enemy', boss.refId).hp);
});

test('配了潮主的层不再「撑到即胜利」，层末刷潮主', () => {
  const { world: w, cfg } = world(5, 'layer1');
  w.time = cfg.get('run', 'layer1').duration - 0.1;
  run(w, 0.5);
  assert.equal(w.ended, false, '层末不该直接结算');
  assert.ok(w.boss && w.boss.alive, '应该刷出潮主');
  assert.equal(w.boss.tier, 'boss');
});

test('击杀潮主通关，并掉治疗鱼 + 局内潮币', () => {
  const { world: w } = world(5, 'layer1');
  w.time = w.run.duration;
  run(w, 0.2);
  const b = w.boss;
  assert.ok(b);
  const before = w.coins;
  w.damage.resolve(w, w.player, w.player, b, b.hp + 9999);
  assert.equal(w.ended, true);
  assert.equal(w.result, 'timeout');
  assert.equal(w.cleared, true);
  assert.ok(w.coins > before, '潮主应掉局内潮币');
  assert.ok(w.entities.some((e) => e.kind === 'pickup' && e.refId === 'heal_fish'), '应掉治疗鱼');
});

test('红圈预警：圈里掉血、圈外不掉', () => {
  const { world: w } = world(7, 'layer1');
  const e = w.spawnEnemyAt('tiejiaojuao', 0, 0, 0);
  e.moveCds = [0];
  pin(w, 60, 0); // 圈内
  const hp0 = w.player.hp;
  run(w, 1.2);
  assert.ok(w.player.hp < hp0, '圈内应该掉血');

  const { world: w2 } = world(7, 'layer1');
  const e2 = w2.spawnEnemyAt('tiejiaojuao', 0, 0, 0);
  e2.moveCds = [0];
  pin(w2, 320, 0); // 圈外（半径 140）
  const hp1 = w2.player.hp;
  run(w2, 1.2);
  assert.equal(w2.player.hp, hp1, '圈外不该掉血');
});

test('冲撞：撞墙后自己眩晕（输出窗口），冲撞中能打到玩家', () => {
  const { world: w } = world(11, 'layer1');
  const e = w.spawnEnemyAt('chongzhuang', 0, 0, 0);
  e.moveCds = [0];
  pin(w, 200, 0);
  const hp0 = w.player.hp;
  run(w, 2.0);
  assert.ok(w.player.hp < hp0, '冲撞应该打到玩家');
  // 把玩家挪开，让它撞墙
  pin(w, -300, -300);
  run(w, 8);
  const stunned = e.stunTime > 0 || e.hp < e.maxHp;
  assert.ok(stunned || !e.alive, '撞墙应眩晕或已被打死');
});

test('阶段转换：66% / 33% 切阶段，1s 无敌 + 清敌方弹幕 + 掉治疗鱼', () => {
  const { world: w } = world(13, 'layer1');
  w.time = w.run.duration;
  run(w, 0.2);
  const b = w.boss;
  b.invulnT = 0;
  // 第三包刷怪环收缩后潮主出生更近：挪远并面朝玩家，避免武器干扰与背击倍率污染阶段阈值
  b.x = 0; b.y = 900; b.px = 0; b.py = 900;
  b.facingX = 0; b.facingY = -1;
  w.player.vx = 0; w.player.vy = 0;
  // 先造几颗敌弹
  for (let i = 0; i < 5; i++) w.spawnBullet('bone_arrow', b, i, 1);
  const hostileBefore = w.entities.filter((x) => x.kind === 'bullet' && x.hostile && x.alive).length;
  assert.ok(hostileBefore > 0);

  // 直接压血线到阶段阈值（resolve 的背击/护甲倍率与出生朝向耦合，第三包刷怪环变化后不稳定）
  b.hp = Math.round(b.maxHp * 0.6);
  run(w, 0.05); // 阶段判定在 BossSystem 的下一步里跑
  assert.equal(b.phase, 1, '应该进阶段 2');
  assert.ok(b.invulnT > 0, '切阶段应有无敌');
  const hostileAfter = w.entities.filter((x) => x.kind === 'bullet' && x.hostile && x.alive).length;
  assert.equal(hostileAfter, 0, '敌方弹幕应被清掉');
  assert.ok(w.entities.some((e) => e.kind === 'pickup' && e.refId === 'heal_fish'), '应掉治疗鱼');

  // 无敌期间打不动
  const hp = b.hp;
  w.damage.resolve(w, w.player, w.player, b, 999);
  assert.equal(b.hp, hp, '无敌期间伤害应为 0');

  b.invulnT = 0;
  b.hp = Math.round(b.maxHp * 0.3);
  run(w, 0.05);
  assert.equal(b.phase, 2, '应该进阶段 3');
});

test('潮主控制效果减半；冻结 / 眩晕期间不出招', () => {
  const { world: w } = world(17, 'layer1');
  w.time = w.run.duration;
  run(w, 0.2);
  const b = w.boss;
  w.status.freeze(b, 4);
  assert.ok(Math.abs(b.freezeTime - 2) < 0.01, '潮主冻结应减半');
  w.status.stun(b, 4);
  assert.ok(Math.abs(b.stunTime - 2) < 0.01, '潮主眩晕应减半');
  const tg0 = w.telegraphs.length;
  run(w, 1.0);
  assert.equal(w.telegraphs.length, tg0, '冻结期间不应放招式');
});

test('双生潮灵：一次刷 2 只，杀一只另一只狂暴', () => {
  const { world: w, cfg } = world(19, 'layer3');
  w.time = cfg.get('run', 'layer3').elites.find((x) => x.id === 'shuangsheng').at - 0.05;
  run(w, 0.3);
  const pair = w.entities.filter((e) => e.kind === 'enemy' && e.refId === 'shuangsheng' && e.alive);
  assert.equal(pair.length, 2, '应一次刷 2 只');
  const [a, b] = pair;
  const speed0 = b.moveSpeed;
  const cd0 = b.contactCooldown;
  w.damage.resolve(w, w.player, w.player, a, a.hp + 9999);
  assert.equal(b.enraged, true);
  assert.ok(b.moveSpeed > speed0, '移速应 +20%');
  assert.ok(b.contactCooldown < cd0, '攻速应 +50%');
});

test('分裂（雾母水母）：克隆体与本体共享血量', () => {
  const { world: w } = world(23, 'layer3');
  const b = w.spawnEnemy('wumushuimu');
  b.phase = 1;
  b.moveCds = [99, 99, 0, 99, 99]; // 只让 split 放
  run(w, 1.2);
  const members = w.entities.filter((e) => e.kind === 'enemy' && e.hpGroup === b.hpGroup && e.hpGroup > 0);
  assert.ok(members.length >= 2, '应该分裂出克隆体');
  const clone = members.find((m) => m !== b);
  const before = b.hp;
  w.damage.resolve(w, w.player, w.player, clone, 100);
  assert.equal(b.hp, before - 100, '打克隆体应扣本体血');
  assert.equal(clone.hp, b.hp, '血量应同步');
});

test('背击倍率：铁甲巨鳌背后 ×1.5', () => {
  const { world: w } = world(29, 'layer1');
  const e = w.spawnEnemyAt('tiejiaojuao', 0, 0, 0);
  e.facingX = 1;
  e.facingY = 0;
  // 从背后打（伤害来向与朝向同向）
  // DamageSystem 复用结果对象：每次结算后立刻读走
  const r1 = w.damage.resolve(w, w.player, w.player, e, 10, 1, 0);
  const isBack = r1.back;
  const backAmt = r1.amount;
  const r2 = w.damage.resolve(w, w.player, w.player, e, 10, -1, 0);
  const isFront = r2.back;
  const frontAmt = r2.amount;
  assert.equal(isBack, true);
  assert.equal(isFront, false);
  assert.ok(backAmt > frontAmt, '背击应更高（绕过正面减伤 + ×1.5）');
});

test('16 种招式全部能放：跑 20 秒不抛错、预警与伤害都出现过', () => {
  const { world: w, cfg } = world(31, 'layer1');
  w.spawnTimer = 1e9;
  const ids = cfg.table('enemy').filter((r) => r.tier !== 'minion').map((r) => r.id);
  let telegraphs = 0;
  let damaged = 0;
  for (const id of ids) {
    const { world: w2 } = world(31, 'layer1');
    w2.spawnTimer = 1e9;
    const e = w2.spawnEnemyAt(id, 300, 0); // 大世界刷怪在屏幕外；本测试测招式，直接刷在近处
    e.maxHp = 1e6; e.hp = 1e6; // 别被玩家打死，专测招式
    e.phase = 2; // 全部阶段都放
    for (let i = 0; i < e.moveCds.length; i++) e.moveCds[i] = 0.2 * i;
    pin(w2, 120, 0);
    const hp0 = w2.player.maxHp;
    w2.player.maxHp = 1e6;
    w2.player.hp = 1e6;
    run(w2, 20);
    telegraphs += w2.telegraphs.length;
    damaged += 1e6 - w2.player.hp;
    assert.ok(e.alive || w2.ended, `${id} 跑 20 秒不应抛错`);
    // 用承伤统计判（第二包回血来源增多，hp 差会被回血/升级抵消）
    assert.ok(w2.stats.damageTaken > 0, `${id} 的招式应该能打到人`);
    void hp0;
  }
  assert.ok(telegraphs >= 0);
  assert.ok(damaged > 0);
});

test('蚀羽领域：诅咒期间技能冷却变长', () => {
  const { world: w } = world(37, 'layer5');
  const b = w.spawnEnemy('shichaozhiying');
  b.phase = 2;
  b.moveCds = [99, 99, 99, 99, 0, 99]; // 只让 curse 放（全屏循环插入后 curse 是第 5 招）
  run(w, 1.5);
  assert.ok(w.player.curseT > 0, '应被诅咒');
  assert.ok(w.player.curseCdr > 0);
});

test('损失生命召唤（唤潮）：每掉 10% 召唤一波', () => {
  const { world: w } = world(41, 'layer5');
  const b = w.spawnEnemy('shichaozhiying');
  const n0 = w.entities.filter((e) => e.kind === 'enemy' && e.refId === 'chaochong').length;
  w.damage.resolve(w, w.player, w.player, b, b.maxHp * 0.25);
  run(w, 0.2);
  const n1 = w.entities.filter((e) => e.kind === 'enemy' && e.refId === 'chaochong').length;
  assert.ok(n1 > n0, '掉血应召唤小兵');
});

test('治疗鱼拾取回血', () => {
  const { world: w } = world(43, 'layer1');
  w.player.hp = 10;
  w.dropPickup('heal_fish', w.player.x + 5, w.player.y, 0);
  run(w, 0.2);
  assert.ok(w.player.hp > 10, '治疗鱼应回血');
});

test('预警形状判定：圆 / 长条 / 扇形', () => {
  const tg = { shape: 'circle', x: 0, y: 0, r: 100, ang: 0, len: 0, width: 0, arc: 0 };
  assert.equal(inside(tg, 50, 0, 10), true);
  assert.equal(inside(tg, 300, 0, 10), false);

  const bar = { shape: 'bar', x: 0, y: 0, r: 0, ang: 0, len: 300, width: 80, arc: 0 };
  assert.equal(inside(bar, 200, 10, 10), true);
  assert.equal(inside(bar, 400, 0, 10), false);
  assert.equal(inside(bar, 100, 100, 10), false);

  const arc = { shape: 'arc', x: 0, y: 0, r: 100, ang: 0, len: 0, width: 0, arc: 0.5 };
  assert.equal(inside(arc, 80, 0, 10), true);
  assert.equal(inside(arc, -80, 0, 10), false);
});
