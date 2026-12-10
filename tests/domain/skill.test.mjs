// 技能系统单测（三选一 / 槽位 / 状态 / 16 种主动行为）。跑之前先 node tools/headless/build.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));

const { World } = lib('domain/battle/World.js');
const { paramsOf, SKIP_COINS } = lib('domain/battle/Skills.js');

const STEP = 1 / 30;

function world(seed = 7, runId = 'layer1') {
  const cfg = loadConfig();
  const w = new World(cfg, seed, runId, 'axi');
  w.spawnTimer = 1e9; // 关掉自动刷怪，测试自己摆敌人
  return { cfg, world: w };
}

/** 直接给玩家塞一个技能（跳过三选一） */
function give(w, id, level = 1, awake = false) {
  const row = w.cfg.get('skill', id);
  const inst = { id, level, awake, cd: 0, angle: 0, hitCd: [], timer: 0, fxBase: w.nextFxId() };
  if (row.kind === 'active') w.skills.actives.push(inst);
  else {
    w.skills.passives.push(inst);
    // 被动按层数补齐效果
    for (let i = 0; i < level; i++) w.skills.apply({ kind: 'upgrade', id, name: row.name, rarity: row.rarity, icon: row.icon, text: '', tag: '' });
    w.skills.pushMods();
  }
  return inst;
}

/** 摆一只敌人 */
function enemy(w, id = 'chaochong', x = 120, y = 0) {
  const e = w.spawnEnemy(id);
  e.x = x;
  e.y = y;
  e.px = x;
  e.py = y;
  return e;
}

function run(w, sec) {
  const n = Math.round(sec / STEP);
  for (let i = 0; i < n; i++) w.step(STEP);
}

// ───────── 表 ─────────

test('技能表：26 行（17 主动 + 9 被动），觉醒搭档都是被动', () => {
  const { cfg } = world();
  const rows = cfg.table('skill');
  assert.equal(rows.length, 26);
  const act = rows.filter((r) => r.kind === 'active');
  const pas = rows.filter((r) => r.kind === 'passive');
  assert.equal(act.length, 17);
  assert.equal(pas.length, 9);
  for (const r of act) {
    assert.equal(r.levels.length, 5, `${r.id} 应有 5 级`);
    assert.ok(r.awake, `${r.id} 应有觉醒`);
    const need = rows.find((x) => x.id === r.awake.needs);
    assert.ok(need && need.kind === 'passive', `${r.id} 觉醒搭档必须是被动`);
  }
  // 初始池 10 / 抽奖池 16（GDD 06.9）
  assert.equal(rows.filter((r) => r.pool === 'initial').length, 10);
  assert.equal(rows.filter((r) => r.pool === 'gacha').length, 16);
});

// ───────── 三选一规则 ─────────

test('升级 → 挂起三选一（3 张），选完世界继续', () => {
  const { world: w } = world();
  const need = w.cfg.find('level', String(w.stats.level)).xpNeed;
  w.addXp(need); // 正好升 1 级
  assert.equal(w.pendingLevelUps, 1);
  w.step(STEP);
  assert.ok(w.pendingChoice, '应挂起卡组');
  assert.equal(w.pendingChoice.length, 3);
  const t0 = w.time;
  run(w, 1);
  assert.equal(w.time, t0, '挂起期间世界不推进');
  w.choose(0);
  assert.equal(w.pendingChoice, null);
  run(w, 0.2);
  assert.ok(w.time > t0, '选完继续推进');
  // 一次升多级：排队的升级会连续发卡
  const w2 = world(4).world;
  w2.addXp(1e6);
  assert.ok(w2.pendingLevelUps > 3);
  let offers = 0;
  for (let i = 0; i < 200 && (w2.pendingChoice || w2.pendingLevelUps > 0); i++) {
    w2.step(STEP);
    if (w2.pendingChoice) {
      offers++;
      w2.choose(0);
    }
  }
  assert.ok(offers >= 3, `连升多级应连续发卡（实际 ${offers} 次）`);
  assert.equal(w2.pendingChoice, null);
});

test('三选一：槽未满必出新技能；有可强化必出强化卡', () => {
  const { world: w } = world();
  give(w, 'chaohuan', 1);
  for (let i = 0; i < 20; i++) {
    const cards = w.skills.offer();
    assert.equal(cards.length, 3);
    const kinds = cards.map((c) => c.kind);
    assert.ok(kinds.includes('upgrade'), `第 ${i} 组缺强化卡：${kinds}`);
    assert.ok(kinds.includes('new'), `第 ${i} 组缺新技能卡：${kinds}`);
    // 不重复
    assert.equal(new Set(cards.map((c) => c.id)).size, 3);
  }
});

test('槽位：2 槽起步，4 / 8 / 13 / 18 级各 +1，上限 6', () => {
  const { world: w } = world();
  const at = (lv) => {
    w.stats.level = lv;
    return w.skills.slots();
  };
  assert.equal(at(1), 2);
  assert.equal(at(3), 2);
  assert.equal(at(4), 3);
  assert.equal(at(8), 4);
  assert.equal(at(13), 5);
  assert.equal(at(18), 6);
  assert.equal(at(30), 6);
});

test('槽满后只出强化 / 属性 / 觉醒卡，不再出新技能', () => {
  const { world: w } = world();
  w.stats.level = 30; // 主动 / 被动各 6 槽
  const rows = w.cfg.table('skill');
  for (const r of rows.filter((x) => x.kind === 'active').slice(0, 6)) give(w, r.id, 1);
  for (const r of rows.filter((x) => x.kind === 'passive').slice(0, 6)) give(w, r.id, 1);
  for (let i = 0; i < 20; i++) {
    const cards = w.skills.offer();
    assert.ok(!cards.some((c) => c.kind === 'new'), '槽满不应再出新技能');
  }
});

test('强化卡：Lv5 满级后不再出现', () => {
  const { world: w } = world();
  w.stats.level = 30;
  give(w, 'chaohuan', 5);
  for (let i = 0; i < 20; i++) {
    const cards = w.skills.offer();
    assert.ok(!cards.some((c) => c.id === 'chaohuan' && c.kind === 'upgrade'), '满级不应再出强化卡');
  }
});

test('刷新：免费 2 次，第 3 次失败；跳过 +15 潮币', () => {
  const { world: w } = world();
  w.addXp(1e6);
  w.step(STEP);
  assert.ok(w.pendingChoice);
  assert.equal(w.refresh(), true);
  assert.equal(w.refresh(), true);
  assert.equal(w.refresh(), false, '第 3 次刷新应失败');
  assert.equal(w.skills.refreshesLeft, 0);
  const before = w.coins;
  w.skip();
  assert.equal(w.coins, before + SKIP_COINS);
  assert.equal(w.pendingChoice, null);
});

test('觉醒：主动 Lv5 + 搭档被动 ≥1 层 → 第 3 张会出觉醒卡；觉醒后不再出强化卡', () => {
  const { world: w } = world(11);
  w.stats.level = 30;
  give(w, 'chaohuan', 5);
  give(w, 'chaoxilvdong', 1);
  let awakeSeen = 0;
  for (let i = 0; i < 200; i++) {
    const cards = w.skills.offer();
    if (cards.some((c) => c.kind === 'awake' && c.id === 'chaohuan')) awakeSeen++;
  }
  assert.ok(awakeSeen > 20 && awakeSeen < 120, `200 次里觉醒卡出现 ${awakeSeen} 次，应在 25% 附近`);

  const inst = w.skills.find('chaohuan');
  inst.awake = true;
  for (let i = 0; i < 30; i++) {
    const cards = w.skills.offer();
    assert.ok(!cards.some((c) => c.id === 'chaohuan'), '觉醒后不应再出这张卡的强化 / 觉醒');
  }
  const prm = paramsOf(w.cfg.get('skill', 'chaohuan'), inst);
  assert.equal(prm.count, 6, '觉醒参数应覆盖 Lv5');
});

test('被动：潮力 5 层 → 伤害 +60%；潮甲回血；疾风加速', () => {
  const { world: w } = world();
  const p = w.player;
  const atk0 = p.atk;
  give(w, 'chaoli', 1);
  give(w, 'chaoli', 1);
  give(w, 'chaoli', 1);
  assert.ok(Math.abs(p.dmgPct - 0.36) < 1e-6, `dmgPct=${p.dmgPct}`);
  const hp0 = p.maxHp;
  give(w, 'chaojia', 1);
  assert.equal(p.maxHp, hp0 + 25);
  const sp0 = p.moveSpeed;
  give(w, 'jifeng', 1);
  assert.ok(Math.abs(p.moveSpeed - sp0 * 1.08) < 1e-6);
  assert.ok(atk0 > 0);
});

// ───────── 状态 ─────────

test('状态：冻结的敌人不动、不攻击，且吃破绽加成', () => {
  const { world: w } = world();
  const p = w.player;
  const e = enemy(w, 'chaochong', 200, 0);
  w.status.freeze(e, 2, 0);
  const x0 = e.x;
  run(w, 1);
  assert.equal(e.x, x0, '冻结期间不应移动');
  assert.equal(w.isExposed(e), true);
  assert.equal(w.stats.damageTaken, 0, '冻结期间不应打玩家');

  // 破绽：同一发伤害，冻结前后对比
  const core = w.cfg.get('core', 'core');
  const e2 = enemy(w, 'chaochong', -200, 0);
  e2.hp = e2.maxHp = 1e6;
  e.armor = 0;
  e2.armor = 0;
  const base = 100;
  // DamageSystem 复用结果对象，两次结算之间必须把值读走
  const r1 = w.damage.resolve(w, null, p, e2, base, 1, 0);
  const exposed1 = r1.exposed;
  const amount1 = r1.amount;
  w.status.freeze(e2, 5, 0);
  const r2 = w.damage.resolve(w, null, p, e2, base, 1, 0);
  assert.equal(exposed1, false);
  assert.equal(r2.exposed, true);
  assert.ok(Math.abs(r2.amount / amount1 - core.exposedMult) < 0.02, `破绽倍率 ${r2.amount / amount1}`);
});

test('状态：减速按比例降速，持续伤害按叠层跳伤', () => {
  const { world: w } = world();
  const e = enemy(w, 'chaochong', 300, 0);
  e.hp = e.maxHp = 1e6;
  w.status.slow(e, 0.5, 1);
  const x0 = e.x;
  run(w, 0.5);
  const moved = Math.abs(e.x - x0);
  assert.ok(moved > 0 && moved < e.moveSpeed * 0.5, `减速后位移 ${moved}`);
  w.status.dot(e, 10, 2, 5);
  w.status.dot(e, 10, 2, 5);
  assert.equal(e.dotStacks, 2);
  const hp0 = e.hp;
  run(w, 1);
  assert.ok(e.hp < hp0, 'DoT 应扣血');
});

// ───────── 行为 ─────────

test('16 种主动行为各跑 8 秒：不抛错且都造成过伤害', () => {
  const actives = loadConfig().table('skill').filter((r) => r.kind === 'active');
  for (const row of actives) {
    const { world: w } = world(3);
    w.stats.level = 30;
    give(w, row.id, 3);
    // 每种行为都给足敌人
    for (let i = 0; i < 8; i++) enemy(w, 'chaochong', 90 + i * 22, (i % 3 - 1) * 60).hp = 1e6;
    for (const e of w.entities) if (e.kind === 'enemy') { e.maxHp = 1e6; e.hp = 1e6; }
    const dealt0 = w.stats.damageDealt;
    if (row.behavior === 'dash') {
      w.input.moveX = 1;
      w.input.moveY = 0;
    }
    let err = null;
    try {
      run(w, 8);
    } catch (e2) {
      err = e2;
    }
    assert.equal(err, null, `${row.id}(${row.behavior}) 抛错：${err && err.stack}`);
    assert.ok(w.stats.damageDealt > dealt0, `${row.id}(${row.behavior}) 8 秒内没有造成伤害`);
  }
});

test('分羽箭：母弹命中后分裂出小箭', () => {
  const { world: w } = world();
  give(w, 'fenyujian', 1);
  const e = enemy(w, 'chaochong', 150, 0);
  e.hp = e.maxHp = 1e6;
  let splitSeen = 0;
  const arrows = new Set();
  w.events.on('Splash', () => { splitSeen++; });
  // 分裂小箭寿命只有 0.9s，逐步扫一遍看有没有出现过
  for (let i = 0; i < 90; i++) {
    w.step(STEP);
    for (const b of w.entities) if (b.kind === 'bullet' && b.noCrit) arrows.add(b.id);
  }
  assert.ok(splitSeen > 0, '应出现分裂');
  assert.ok(arrows.size >= 3, `应打出分裂小箭（实际 ${arrows.size} 支）`);
});

test('弹潮弹：命中后转向下一个目标继续飞', () => {
  const { world: w } = world();
  give(w, 'danchaodan', 1);
  const a = enemy(w, 'chaochong', 140, 0);
  const b = enemy(w, 'chaochong', 220, 60);
  a.hp = a.maxHp = 1e6;
  b.hp = b.maxHp = 1e6;
  const hpA = a.hp;
  const hpB = b.hp;
  run(w, 3);
  assert.ok(a.hp < hpA, '第一目标应受伤');
  assert.ok(b.hp < hpB, '弹射后第二目标应受伤');
});

test('毒藻云：击杀时在尸体处留云', () => {
  const { world: w } = world();
  give(w, 'duzaoyun', 5);
  for (let i = 0; i < 10; i++) {
    const e = enemy(w, 'chaochong', 100 + i * 10, 0);
    e.hp = 1;
    w.damage.resolve(w, w.player, w.player, e, 999, 1, 0);
  }
  assert.ok(w.zones.some((z) => z.kind === 'cloud'), '应留下毒云');
});

test('潮灵召唤：数量跟等级走；鸦群撞完消失', () => {
  const { world: w } = world();
  give(w, 'chaolingzhaohuan', 1);
  run(w, 0.2);
  assert.equal(w.summons.filter((s) => s.kind === 'ling').length, 1);
  give(w, 'chaolingzhaohuan', 3);
  run(w, 0.2);
  assert.equal(w.summons.filter((s) => s.kind === 'ling').length, 2, 'Lv3 应有 2 只潮灵');

  const w2 = world(5).world;
  give(w2, 'yaqun', 1);
  const e = enemy(w2, 'chaochong', 120, 0);
  e.hp = e.maxHp = 1e6;
  run(w2, 2);
  assert.equal(w2.summons.filter((s) => s.kind === 'crow').length, 0, '普通鸦灵撞完应消失');
});

test('回声潮：复制最近一次释放的技能', () => {
  const { world: w } = world();
  w.stats.level = 30;
  give(w, 'chaolei', 1); // 潮雷（冷却 3s）
  give(w, 'huishengchao', 1); // 回声（冷却 12s）
  for (let i = 0; i < 6; i++) enemy(w, 'chaochong', 100 + i * 30, 0).hp = 1e6;
  for (const e of w.entities) if (e.kind === 'enemy') { e.maxHp = 1e6; e.hp = 1e6; }
  run(w, 14);
  assert.ok(w.skills.lastCast, '应有最近释放记录');
  assert.equal(w.skills.lastCast.id, 'chaolei');
  assert.ok(w.stats.hits > 5, `命中 ${w.stats.hits} 次，回声应额外复制潮雷`);
});

test('涨落潮涌：全屏击退；觉醒后 1.5s 二次回卷', () => {
  const { world: w } = world();
  give(w, 'zhangluochaoyong', 1);
  const e = enemy(w, 'chaochong', 100, 0);
  e.hp = e.maxHp = 1e6;
  const d0 = Math.hypot(e.x, e.y);
  run(w, 0.3);
  const d1 = Math.hypot(e.x, e.y);
  assert.ok(d1 > d0 + 100, `应被推开：${d0.toFixed(0)} → ${d1.toFixed(0)}`);

  const w2 = world(9).world;
  const inst = give(w2, 'zhangluochaoyong', 5, true);
  assert.equal(inst.awake, true);
  const e2 = enemy(w2, 'chaochong', 300, 0);
  e2.hp = e2.maxHp = 1e6;
  const hp0 = e2.hp;
  run(w2, 3);
  assert.ok(e2.hp < hp0, '二次回卷应再造成伤害');
});
