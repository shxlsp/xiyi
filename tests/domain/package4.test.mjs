// 第四包单测：技能池过滤 / 特质补齐 / 休息三选一 / 无尽模式 / 障碍物变体。
// 跑之前先 npm run headless:build（VM 副本无 scripts 时用 XIYI_TSC 指向本地 tsc）。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire} from 'node:module';
import { loadConfig} from '../../tools/headless/run.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const lib = (p) => require(path.join(root, '.tmp/headless', p));

const { World} = lib('domain/battle/World.js');

const STEP = 1 / 30;

function fresh(seed = 7, runId = 'layer1', playerId = 'axi', options = {}) {
  const cfg = loadConfig();
  const w = new World(cfg, seed, runId, playerId, {}, options);
  w.spawnTimer = 1e9; // 关掉自动刷怪，测试自己摆
  return { cfg, world: w};
}

function run(w, sec) {
  const steps = Math.round(sec / STEP);
  for (let i = 0; i < steps; i++) {
    if (w.pendingChoice) w.autoChoose();
    if (w.pendingRestChoice) w.autoChooseRest();
    w.step(STEP);
  }
}

/** 直接塞一个技能实例（跳过三选一） */
function give(w, id, level = 1) {
  const row = w.cfg.get('skill', id);
  const inst = { id, level, awake: false, cd: 0, angle: 0, hitCd: [], timer: 0, fxBase: w.nextFxId()};
  if (row.kind === 'active') w.skills.actives.push(inst);
  else w.skills.passives.push(inst);
  return inst;
}

// ───────── 1. 技能池过滤 ─────────

test('技能池：未解锁时 gacha 技能不进 offer，initial 照常出现', () => {
  const { cfg, world: w} = fresh(11, 'layer1', 'axi', { unlockedSkillIds: []});
  w.stats.level = 18; // 槽位拉满
  const gacha = new Set(cfg.table('skill').filter((r) => r.pool === 'gacha').map((r) => r.id));
  let sawInitialNew = false;
  for (let i = 0; i < 200; i++) {
    for (const c of w.skills.offer()) {
      assert.ok(!gacha.has(c.id), `未解锁 gacha 技能 ${c.id} 不应出现`);
      if (c.kind === 'new') sawInitialNew = true;
    }
  }
  assert.ok(sawInitialNew, 'initial 新技能应能出现');
});

test('技能池：解锁后 gacha 技能进 offer（数组与 Set 两种传法）', () => {
  const { world: w} = fresh(13, 'layer1', 'axi', { unlockedSkillIds: new Set(['yurenzhen'])});
  w.stats.level = 18;
  let saw = false;
  for (let i = 0; i < 500 &&!saw; i++) {
    saw = w.skills.offer().some((c) => c.kind === 'new' && c.id === 'yurenzhen');
  }
  assert.ok(saw, '解锁的羽刃阵应能出现在三选一');
  // 未解锁的其它 gacha 仍不出现
  for (let i = 0; i < 100; i++) {
    for (const c of w.skills.offer()) {
      if (c.kind === 'new') assert.ok(c.id === 'yurenzhen' || w.cfg.get('skill', c.id).pool === 'initial');
    }
  }
});

test('技能池：不传已解锁集合时全进池（无头模拟兼容）', () => {
  const { cfg, world: w} = fresh(17);
  w.stats.level = 18;
  const gacha = new Set(cfg.table('skill').filter((r) => r.pool === 'gacha').map((r) => r.id));
  let sawGacha = false;
  for (let i = 0; i < 200 &&!sawGacha; i++) {
    sawGacha = w.skills.offer().some((c) => c.kind === 'new' && gacha.has(c.id));
  }
  assert.ok(sawGacha, '不过滤时 gacha 技能应进池');
});

test('技能池：觉醒条件可达——解锁觉醒搭档被动后能抽到并出觉醒卡', () => {
  const { world: w} = fresh(19, 'layer1', 'axi', { unlockedSkillIds: ['ruiyu']});
  w.stats.level = 18;
  give(w, 'fenyujian', 5); // 分羽箭 Lv5，觉醒需锐羽（gacha 被动）
  let ruiyuCard = null;
  for (let i = 0; i < 1000 &&!ruiyuCard; i++) {
    ruiyuCard = w.skills.offer().find((c) => c.kind === 'new' && c.id === 'ruiyu') || null;
  }
  assert.ok(ruiyuCard, '解锁后应能抽到锐羽');
  w.skills.apply(ruiyuCard);
  let awake = false;
  for (let i = 0; i < 500 &&!awake; i++) {
    awake = w.skills.offer().some((c) => c.kind === 'awake' && c.id === 'fenyujian');
  }
  assert.ok(awake, 'Lv5 + 搭档被动后应出觉醒卡');
});

test('技能池：初始池抽空且 gacha 未解锁时属性卡兜底恒 3 张、不出重复新技能', () => {
  const { cfg, world: w} = fresh(23, 'layer1', 'axi', { unlockedSkillIds: []});
  w.stats.level = 18;
  for (const r of cfg.table('skill')) {
    if (r.pool!== 'initial') continue;
    give(w, r.id, r.kind === 'active'? 5: r.maxLevel);
  }
  const cards = w.skills.offer();
  assert.equal(cards.length, 3);
  // 无新技能可出：只剩属性卡兜底（潮雷觉醒搭档潮力是 initial，可能出觉醒卡，属合法）
  assert.ok(cards.every((c) => c.kind === 'stat' || c.kind === 'awake'), '不应出新技能/强化卡');
});

test('技能池：稀有度保底池同样过滤未解锁 gacha', () => {
  const { cfg, world: w} = fresh(29, 'layer1', 'axi', { unlockedSkillIds: []});
  w.stats.level = 18;
  const gacha = new Set(cfg.table('skill').filter((r) => r.pool === 'gacha').map((r) => r.id));
  for (let i = 0; i < 100; i++) {
    for (const c of w.skills.offer('rare')) {
      assert.ok(!gacha.has(c.id), `保底不应塞未解锁 gacha ${c.id}`);
    }
  }
});

// ───────── 2. 特质盘点补齐 ─────────

test('特质：起始等级补偿结清已跨过的每 5 级加成（第四包补齐）', () => {
  const { cfg, world: w} = fresh(7, 'layer5', 'axi'); // startLevel 19，跨过 5/10/15
  const base = cfg.get('player', 'axi');
  assert.equal(w.stats.level, 19);
  assert.ok(w.player.moveSpeed > base.moveSpeed * 1.15, '移速应吃 3 次 +5%');
  assert.ok(w.player.atk > (base.atk + 18 * 1.5) * 1.15, 'ATK 应吃 3 次 +5%');
  // layer1 开局未跨过 5 级：无加成
  const { world: w1} = fresh(7, 'layer1', 'axi');
  assert.equal(w1.player.moveSpeed, base.moveSpeed);
});

test('特质描述与参数同步：无「待接入」残留', () => {
  const cfg = loadConfig();
  for (const r of cfg.table('player')) {
    assert.ok(!r.traitDesc.includes('待接入'), `${r.id} traitDesc 不应再写待接入`);
    assert.ok(r.trait && Object.keys(r.trait).length > 0, `${r.id} 应有 trait 参数`);
  }
});

// ───────── 3. 休息房三选一 ─────────

test('休息三选一：首次进入篝火半径触发、选项数值来自 core.rest、每堆只触发一次', () => {
  const { cfg, world: w} = fresh(31);
  const rest = cfg.get('core', 'core').rest;
  const events = [];
  w.events.on('RestChoiceOffer', (e) => events.push(e));
  const f = w.campfires[0];
  w.player.x = f.x;
  w.player.y = f.y;
  w.step(STEP);
  assert.ok(w.pendingRestChoice, '应挂起休息三选一');
  assert.equal(events.length, 1);
  assert.equal(events[0].campfireId, f.id);
  assert.deepEqual(events[0].options.map((o) => o.id), ['heal', 'atk', 'coins']);
  assert.equal(events[0].options[0].value, rest.healPct);
  assert.equal(events[0].options[1].value, rest.atkPct);
  assert.equal(events[0].options[2].value, rest.coins);
  // 选攻击强化
  const atk0 = w.player.atk;
  const chosen = [];
  w.events.on('RestChoiceChosen', (e) => chosen.push(e));
  w.chooseRest(1);
  assert.equal(w.pendingRestChoice, null);
  assert.ok(Math.abs(w.player.atk - atk0 * (1 + rest.atkPct)) < 1e-9);
  assert.deepEqual(chosen, [{ campfireId: f.id, optionId: 'atk'}]);
  // 还站在同一堆里：不再触发
  run(w, 1);
  assert.equal(events.length, 1, '同一堆篝火只触发一次');
  assert.equal(w.pendingRestChoice, null);
});

test('休息三选一：回血与潮币选项生效，bot 自动选回血不卡死', () => {
  const { cfg, world: w} = fresh(37);
  const rest = cfg.get('core', 'core').rest;
  const p = w.player;
  p.hp = Math.round(p.maxHp * 0.4);
  const f0 = w.campfires[0];
  p.x = f0.x; p.y = f0.y;
  w.step(STEP);
  assert.ok(w.pendingRestChoice);
  const hpBefore = p.hp;
  w.autoChooseRest(); // bot 默认回血
  assert.equal(w.pendingRestChoice, null);
  assert.ok(p.hp >= hpBefore + Math.round(p.maxHp * rest.healPct) - 1, '应回复 core.rest.healPct');
  assert.ok((w.stats.healBySource.rest || 0) > 0, '回血来源记 rest');
  // 第二堆选潮币
  const f1 = w.campfires[1];
  p.x = f1.x; p.y = f1.y;
  w.step(STEP);
  assert.ok(w.pendingRestChoice, '第二堆应再次触发');
  const coins0 = w.coins;
  w.chooseRest(2);
  assert.equal(w.coins, coins0 + rest.coins);
});

test('休息三选一：熄灭（out）的篝火不触发，pending 未选时不叠触发', () => {
  const { world: w} = fresh(41);
  const f0 = w.campfires[0];
  f0.state = 'out';
  f0.cdT = 999;
  w.player.x = f0.x; w.player.y = f0.y;
  w.step(STEP);
  assert.equal(w.pendingRestChoice, null, '熄灭篝火不触发');
  assert.equal(f0.restUsed, false);
  // 触发一堆后未选，走到另一堆不叠触发
  const f1 = w.campfires[1];
  w.player.x = f1.x; w.player.y = f1.y;
  w.step(STEP);
  assert.ok(w.pendingRestChoice);
  const firstId = w.pendingRestChoice.campfireId;
  const f2 = w.campfires[2];
  w.player.x = f2.x; w.player.y = f2.y;
  w.step(STEP);
  assert.equal(w.pendingRestChoice.campfireId, firstId, 'pending 未选时不叠触发');
  assert.equal(f2.restUsed, false);
});

// ───────── 4. 无尽模式 ─────────

test('无尽：波次随时间推进并发 EndlessWave，强度按 core.endless 递增', () => {
  const { cfg, world: w} = fresh(43, 'layer5', 'axi', { endless: true});
  const ecfg = cfg.get('core', 'core').endless;
  const waves = [];
  w.events.on('EndlessWave', (e) => waves.push(e.wave));
  assert.equal(w.endlessWave, 1);
  const e1 = w.spawnEnemy('chaochong');
  const hp1 = e1.maxHp;
  w.kill(e1);
  w.time = ecfg.waveSec * 2 + 1; // 进入第 3 波
  w.step(STEP);
  assert.equal(w.endlessWave, 3);
  assert.deepEqual(waves, [3]);
  const e3 = w.spawnEnemy('chaochong');
  const expect = Math.round(hp1 * Math.pow(1 + ecfg.hpGrowthPerWave, 2));
  assert.equal(e3.maxHp, expect, '第 3 波生命应按 (1+growth)^2 成长');
});

test('无尽：周期潮孽/潮主，击杀潮主不结束，结算纪录产出', () => {
  const { cfg, world: w} = fresh(47, 'layer5', 'axi', { endless: true});
  const ecfg = cfg.get('core', 'core').endless;
  // 第 2 波刷潮孽（eliteEveryWaves=2）
  w.time = ecfg.waveSec + 1;
  w.step(STEP);
  assert.equal(w.endlessWave, 2);
  const elites = w.entities.filter((e) => e.alive && e.tier === 'elite');
  assert.ok(elites.length >= 1, '第 2 波应刷潮孽');
  for (const e of elites) w.kill(e);
  assert.equal(w.endlessElitesKilled, elites.length);
  while (w.pendingLevelUps > 0 || w.pendingChoice) { if (!w.pendingChoice) w.step(STEP); if (w.pendingChoice) w.autoChoose(); }
  // 第 5 波刷潮主（bossEveryWaves=5）
  w.time = ecfg.waveSec * 4 + 1;
  w.step(STEP);
  assert.equal(w.endlessWave, 5);
  assert.ok(w.boss && w.boss.alive, '第 5 波应刷潮主');
  w.kill(w.boss);
  assert.equal(w.ended, false, '无尽击杀潮主不结束本局');
  assert.equal(w.cleared, false);
  assert.equal(w.endlessBossesKilled, 1);
  const rec = w.endlessRecord();
  assert.equal(rec.wave, 5);
  assert.equal(rec.playerId, 'axi');
  assert.equal(rec.runId, 'layer5');
  assert.ok(rec.timeSec >= ecfg.waveSec * 4);
  assert.ok(rec.kills >= elites.length + 1);
  assert.equal(rec.bossesKilled, 1);
  assert.equal(rec.result, null);
});

test('无尽：超过层 duration 不按时间结束（无时长上限）', () => {
  const { world: w} = fresh(53, 'layer1', 'axi', { endless: true});
  w.time = w.run.duration + 30;
  run(w, 2);
  assert.equal(w.ended, false);
  assert.ok(w.endlessWave >= 2);
});

// ───────── 5. 障碍物变体 ─────────

test('障碍物：散布数量/资产键/避开出生点与篝火，按层主题选类型', () => {
  const { cfg, world: w} = fresh(59, 'layer2');
  const ocfg = cfg.get('core', 'core').obstacles;
  assert.equal(w.obstacles.length, ocfg.count);
  for (const o of w.obstacles) {
    assert.ok(o.kind === 'wreck' || o.kind === 'coral');
    assert.equal(o.skin, o.kind === 'wreck'
    ? 'deco:chenchuanlin_chuanleigu': 'deco:chenchuanlin_shanhucong');
    assert.ok(Math.hypot(o.x, o.y) >= ocfg.minCenterDist - 1, '避开出生点');
    for (const f of w.campfires) {
      assert.ok(Math.hypot(o.x - f.x, o.y - f.y) >= ocfg.minCampfireDist - 1, '避开篝火');
    }
  }
  // 主题：沉船林（layer2）沉船占比 > 雾礁（layer3），多图聚合
  let wreck2 = 0; let total2 = 0; let wreck3 = 0; let total3 = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const a = fresh(seed, 'layer2').world;
    wreck2 += a.obstacles.filter((o) => o.kind === 'wreck').length;
    total2 += a.obstacles.length;
    const b = fresh(seed, 'layer3').world;
    wreck3 += b.obstacles.filter((o) => o.kind === 'wreck').length;
    total3 += b.obstacles.length;
  }
  assert.ok(wreck2 / total2 > wreck3 / total3, `沉船林沉船占比 ${wreck2}/${total2} 应高于雾礁 ${wreck3}/${total3}`);
});

test('障碍物：玩家与敌人移动被圆形阻挡推出，玩家子弹被挡', () => {
  const { world: w} = fresh(61, 'layer1');
  const o = w.obstacles[0];
  const p = w.player;
  // 玩家站进障碍物中心 → 一步后被推出到半径外
  p.x = o.x; p.y = o.y;
  w.step(STEP);
  assert.ok(Math.hypot(p.x - o.x, p.y - o.y) >= o.radius + p.radius - 0.01, '玩家应被推出');
  // 敌人同理
  const e = w.spawnEnemy('chaochong');
  e.x = o.x; e.y = o.y;
  w.step(STEP);
  assert.ok(Math.hypot(e.x - o.x, e.y - o.y) >= o.radius + e.radius - 0.01, '敌人应被推出');
  // 玩家子弹飞入障碍物 → 消失（与骨墙一致）
  p.x = o.x - o.radius - 30;
  p.y = o.y;
  const b = w.spawnBullet('feather_dart', p, 0, 1);
  b.x = o.x - o.radius - 5;
  b.y = o.y;
  w.step(STEP);
  assert.ok(b.gone, '玩家子弹应被障碍物挡下');
  assert.ok(w.pointInObstacle(o.x, o.y, 0));
  assert.ok(!w.pointInObstacle(o.x + o.radius + 50, o.y, 0));
});
