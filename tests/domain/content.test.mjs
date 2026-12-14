// 内容层单测：角色 / 关卡 / 敌人 / 武器形态 / 局外成长（天赋、兑换、解锁、结算、存档）。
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
const { Meta } = lib('meta/Meta.js');
const { memoryStore, SAVE_KEY } = lib('meta/Save.js');

const STEP = 1 / 30;

function world(playerId = 'axi', runId = 'layer1', seed = 7, mods = {}) {
  const cfg = loadConfig();
  const w = new World(cfg, seed, runId, playerId, mods);
  w.spawnTimer = 1e9; // 关掉自动刷怪
  return { cfg, world: w };
}

/** GDD 5.5 属性分公式 */
function score(row) {
  return row.maxHp / 10 + row.atk + row.armor * 2 + row.moveSpeed / 20 + (1 / row.weapon.cooldown) * 10 + row.weapon.range / 40;
}

// ───────── 角色 ─────────

test('角色：8 个角色，属性分落在 GDD 5.5 的 52–58 区间', () => {
  const { cfg } = world();
  const rows = cfg.table('player');
  assert.equal(rows.length, 8);
  for (const r of rows) {
    const s = score(r);
    assert.ok(s >= 52 && s <= 58, `${r.id} 属性分 ${s.toFixed(2)} 超出区间`);
  }
  // 付费角色不能比均值强（GDD 5.5 硬要求）
  const avg = rows.reduce((a, r) => a + score(r), 0) / rows.length;
  assert.ok(score(cfg.get('player', 'lingxi')) <= avg, '聆汐属性分不应高于均值');
});

test('角色：解锁条件覆盖 初始 / 通关 / 成就 / 付费 四类', () => {
  const { cfg } = world();
  const types = new Set(cfg.table('player').map((r) => r.unlock.type));
  assert.deepEqual([...types].sort(), ['achievement', 'clear', 'default', 'paid']);
  assert.equal(cfg.get('player', 'lingxi').unlock.price, 198);
  assert.equal(cfg.get('player', 'lingxi').name, '聆汐');
});

test('角色：近战武器（石礁）直接结算并击退，不产生子弹', () => {
  const { cfg, world: w } = world('shijiao');
  const p = w.player;
  const e = w.spawnEnemy('chaochong');
  e.x = 80; e.y = 0; e.px = 80; e.py = 0;
  let swung = 0;
  w.events.on('MeleeSwung', () => swung++);
  for (let i = 0; i < 30 * 3; i++) w.step(STEP);
  assert.ok(swung > 0, '应该挥过武器');
  assert.equal(w.stats.shots, swung, '近战不开枪');
  assert.equal(w.countAlive('bullet'), 0, '近战不产生子弹实体');
  assert.ok(w.stats.hits === 0 || w.stats.kills > 0);
  assert.ok(e.x > 80 || !e.alive, '击退应该把敌人推开');
  assert.ok(cfg.get('player', 'shijiao').weapon.kind === 'melee');
});

test('角色：追踪弹（溯光）会转向敌人', () => {
  const { world: w } = world('suguang');
  const p = w.player;
  const e = w.spawnEnemy('dunang');
  e.x = 0; e.y = 200; e.px = 0; e.py = 200;
  e.moveSpeed = 0; // 钉住，只看子弹转向
  const b = w.spawnBullet('egret_dart', p, 0, 1, w.cfg.get('player', 'suguang').weapon);
  const vx0 = b.vx;
  for (let i = 0; i < 10; i++) w.step(STEP);
  assert.ok(b.vy > 0, `子弹应该朝上转向，实际 vy=${b.vy}`);
  assert.ok(b.vx < vx0, '转向后水平分量应该变小');
  assert.ok(e.hp < e.maxHp, '追踪弹应该命中');
});

test('角色：溅射（聆汐）命中后波及周围敌人', () => {
  const { world: w } = world('lingxi');
  const p = w.player;
  const a = w.spawnEnemy('chaochong');
  const b = w.spawnEnemy('chaochong');
  a.x = 120; a.y = 0; a.px = 120; a.py = 0; a.moveSpeed = 0;
  b.x = 150; b.y = 20; b.px = 150; b.py = 20; b.moveSpeed = 0;
  let splash = 0;
  w.events.on('Splash', () => splash++);
  for (let i = 0; i < 30 * 3; i++) w.step(STEP);
  assert.ok(splash > 0, '应该触发过溅射');
  assert.ok(b.hp < b.maxHp, '溅射范围内的第二个敌人应该掉血');
});

// ───────── 敌人 ─────────

test('敌人：7 小兵 + 5 潮孽 + 5 潮主；铁甲潮蟹正面减伤、背击绕过', () => {
  const { cfg, world: w } = world();
  assert.equal(cfg.table('enemy').length, 17);
  assert.equal(cfg.table('enemy').filter((r) => r.tier === 'minion').length, 7);
  const p = w.player;
  p.critRate = 0;
  const e = w.spawnEnemy('tiejiaoxie');
  e.x = 100; e.y = 0; e.px = 100; e.py = 0;
  const cr = cfg.get('core', 'core');
  const bullet = w.spawnBullet('feather_dart', p, 0, 1);

  e.facingX = -1; e.facingY = 0; // 面向玩家 = 正面
  const front = w.damage.resolve(w, p, bullet, e, 100).amount;
  const expectFront = Math.round(100 * (1 - 0.3) * (1 - e.armor / (e.armor + cr.armorK)));
  assert.equal(front, expectFront);

  e.facingX = 1; e.facingY = 0; // 背对玩家
  const back = w.damage.resolve(w, p, bullet, e, 100).amount;
  assert.ok(back > front, `背击 ${back} 应该高于正面 ${front}`);
});

test('敌人：礁弓手保持距离并开火，敌方弹打玩家', () => {
  const { world: w } = world();
  const p = w.player;
  const e = w.spawnEnemy('jiaogongshou');
  e.x = 260; e.y = 0; e.px = 260; e.py = 0;
  let fired = 0;
  let hostileSeen = 0;
  w.events.on('BulletFired', () => fired++);
  const hp0 = p.hp;
  for (let i = 0; i < 30 * 4; i++) {
    w.step(STEP);
    for (const b of w.entities) {
      if (b.kind === 'bullet' && b.hostile && !b.gone) hostileSeen++;
    }
  }
  assert.equal(fired, w.stats.shots, '敌方弹不该计入玩家 BulletFired / shots');
  assert.ok(hostileSeen > 0, '应该出现过敌方弹');
  assert.ok(p.hp < hp0, '站着不动应该被射中');
});

// ───────── 关卡 ─────────

test('关卡：5 层，层系数逐层递增（生命 / 伤害为原型期标定值，移速按 GDD 7.1）', () => {
  const { cfg } = world();
  const rows = cfg.table('run');
  assert.equal(rows.length, 5);
  // 生命 / 伤害：2026-12-11 第二包标定（大世界+4 特质+回血三来源+受击无敌窗口统一后
  // bot 矩阵 runs=20，通关率 66/47/51/34/31%）。深层 hpMult 大幅高于 GDD 7.1 原值
  // （1.00/2.15/3.80/6.30/10.00 与 1.00/1.80/2.80/4.00/5.60），因无头模拟深层预发
  // 技能卡使玩家 DPS 远超 GDD 假设的成长曲线；真机无预发时需重新标定，见第二包验收文档。
  assert.deepEqual(rows.map((r) => r.hpMult), [0.8, 1.35, 8.6, 8.8, 14.0]);
  assert.deepEqual(rows.map((r) => r.dmgMult), [0.85, 0.95, 1.2, 2.15, 2.75]);
  // 移速 / 经验：GDD 7.1 原值
  assert.deepEqual(rows.map((r) => r.speedMult), [1.0, 1.03, 1.06, 1.09, 1.12]);
  assert.deepEqual(rows.map((r) => r.xpMult), [1.0, 1.5, 2.5, 3.5, 4.5]);
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i].hpMult > rows[i - 1].hpMult, '生命系数必须逐层递增');
    assert.ok(rows[i].dmgMult > rows[i - 1].dmgMult, '伤害系数必须逐层递增');
    assert.ok(rows[i].duration > rows[i - 1].duration, '时长必须逐层递增');
  }
  for (const r of rows) assert.ok(r.enemies.length >= 3, `${r.id} 敌人组合太少`);
});

test('关卡：第 5 层的敌人血量 / 伤害 / 经验按层系数放大', () => {
  const { cfg, world: w } = world('axi', 'layer5');
  const row = cfg.get('enemy', 'chaochong');
  const run = cfg.get('run', 'layer5');
  const e = w.spawnEnemy('chaochong');
  assert.equal(e.maxHp, Math.round(row.hp * run.hpMult));
  assert.equal(e.atk, row.atk * run.dmgMult);
  assert.equal(e.value, row.xp * run.xpMult);
  assert.ok(Math.abs(e.moveSpeed - row.moveSpeed * run.speedMult) < 1e-6);
});

test('关卡：起始等级补偿按 GDD 14.1 预期等级生效', () => {
  const { cfg, world: w } = world('axi', 'layer3');
  const base = cfg.get('player', 'axi');
  assert.equal(w.stats.level, 11);
  // 1..10 级累计成长 = 10 × 1.5 ATK / 10 × 5 HP；
  // 第四包补齐【见习】：已跨过 5/10 级各 +5% 全属性（补偿结清口径，乘在补偿后总量上）
  assert.ok(Math.abs(w.player.atk - (base.atk + 15) * 1.05 * 1.05) < 1e-6);
  assert.equal(w.player.maxHp, Math.round(Math.round((base.maxHp + 50) * 1.05) * 1.05));
});

// ───────── 角色特质 ─────────

test('特质【老练】：石礁生命低于 50% 时护甲 +5', () => {
  const { world: w } = world('shijiao');
  const p = w.player;
  const base = p.armor;
  w.step(STEP);
  assert.equal(p.armor, base, '满血不加护甲');
  p.hp = p.maxHp * 0.4;
  w.step(STEP);
  assert.equal(p.armor, base + 5);
});

test('特质【吞噬】：北冥每次击杀 +0.2 ATK，上限 +18（第二包平衡下调，原 GDD +0.3/+40）', () => {
  const { world: w } = world('beiming');
  const p = w.player;
  const atk0 = p.atk;
  for (let i = 0; i < 3; i++) w.kill(w.spawnEnemy('chaochong'));
  assert.ok(Math.abs(p.atk - (atk0 + 0.6)) < 1e-6);
  for (let i = 0; i < 200; i++) w.kill(w.spawnEnemy('chaochong'));
  assert.ok(Math.abs(p.killAtkGain - 18) < 1e-6, `吞噬上限 18，实际 ${p.killAtkGain}`);
});

test('特质【潮佑】：聆汐每 11s 生成吸收 13% 最大生命的护盾（第二包平衡下调，原 10s/15%）', () => {
  const { world: w } = world('lingxi');
  const p = w.player;
  for (let i = 0; i < 30 * 11 + 2; i++) w.step(STEP);
  assert.equal(p.shieldMax, Math.round(p.maxHp * 0.13));
  assert.equal(p.shield, p.shieldMax);
  // 护盾先于生命扣
  const hp0 = p.hp;
  const e = w.spawnEnemy('chaochong');
  w.damage.resolve(w, null, e, p, 10);
  assert.equal(p.hp, hp0, '护盾应该吃满这次伤害');
  assert.equal(p.shield, p.shieldMax - 10);
});

test('特质【见习】：阿汐每 5 级全属性 +5%', () => {
  const { cfg, world: w } = world('axi');
  const p = w.player;
  const atk0 = p.atk;
  const speed0 = p.moveSpeed;
  // 直接给够升到 5 级的经验
  for (let lv = 1; lv < 5; lv++) w.addXp(cfg.get('level', String(lv)).xpNeed);
  assert.equal(w.stats.level, 5);
  assert.ok(p.atk > atk0 * 1.05, '5 级应该触发一次 +5%');
  assert.ok(p.moveSpeed >= speed0 * 1.05 - 1e-6, `移速应该 +5%，实际 ${p.moveSpeed} / ${speed0}`);
});

// ───────── 局外成长 ─────────

function meta() {
  const cfg = loadConfig();
  return { cfg, meta: new Meta(cfg, memoryStore()) };
}

test('天赋：购买扣潮币、等级累加、加成折算进 RunMods', () => {
  const { meta: m } = meta();
  const coins0 = m.data.coins;
  assert.equal(m.talentLevel('chaoli'), 0);
  assert.equal(m.talentNextCost('chaoli'), 100);
  assert.equal(m.buyTalent('chaoli').ok, true);
  assert.equal(m.data.coins, coins0 - 100);
  assert.equal(m.talentLevel('chaoli'), 1);
  assert.equal(m.runMods().atkAdd, 2);

  // 潮币不够要拒绝，且不扣钱
  m.data.coins = 10;
  const r = m.buyTalent('chaojia');
  assert.equal(r.ok, false);
  assert.equal(m.data.coins, 10);
});

test('天赋：满级后不能再买', () => {
  const { meta: m } = meta();
  m.data.coins = 99999;
  const row = m.cfg.get('talent', 'fengyu');
  for (let i = 0; i < row.maxLevel; i++) assert.equal(m.buyTalent('fengyu').ok, true);
  assert.equal(m.talentNextCost('fengyu'), null);
  assert.equal(m.buyTalent('fengyu').ok, false);
});

test('天赋：加成真的进到战斗里（潮力 +2 ATK、疾行 +3% 移速）', () => {
  const mods = { atkAdd: 2, moveSpeedPct: 0.03 };
  const { cfg, world: w } = world('axi', 'layer1', 7, mods);
  const base = cfg.get('player', 'axi');
  assert.equal(w.player.atk, base.atk + 2);
  assert.ok(Math.abs(w.player.moveSpeed - base.moveSpeed * 1.03) < 1e-6);
});

test('兑换：按比例兑换并受每日上限约束', () => {
  const { meta: m } = meta();
  m.rollDaily('2026-12-10');
  m.data.coins = 10000;
  const r = m.exchange('ex_chaobi_chaosha'); // 1000 潮币 → 100 潮砂，上限 150
  assert.equal(r.ok, true);
  assert.equal(m.data.coins, 9000);
  assert.equal(m.currency('chaosha'), 100);
  assert.equal(m.exchangeLeft('ex_chaobi_chaosha'), 50);
  const r2 = m.exchange('ex_chaobi_chaosha');
  assert.equal(r2.ok, false, '剩余额度不足一次兑换');
  assert.equal(m.data.coins, 9000, '失败不应扣钱');
  // 跨天重置
  m.rollDaily('2026-12-11');
  assert.equal(m.exchangeLeft('ex_chaobi_chaosha'), 150);
});

test('角色：付费角色扣潮晶解锁，未买前不可用', () => {
  const { cfg, meta: m } = meta();
  const row = cfg.get('player', 'lingxi');
  assert.equal(m.ownsCharacter(row), false);
  assert.equal(m.unlockText(row.unlock), '198 潮晶');
  m.data.crystal = 100;
  assert.equal(m.buyCharacter('lingxi').ok, false, '潮晶不足');
  m.data.crystal = 200;
  assert.equal(m.buyCharacter('lingxi').ok, true);
  assert.equal(m.data.crystal, 2);
  assert.equal(m.ownsCharacter(row), true);
  assert.equal(m.buyCharacter('lingxi').ok, false, '不能重复买');
});

test('解锁：通关第 1 层解锁溯光与第 2 层', () => {
  const { cfg, meta: m } = meta();
  assert.equal(m.ownsCharacter(cfg.get('player', 'suguang')), false);
  assert.equal(m.isLayerUnlocked(cfg.get('run', 'layer2')), false);

  const res = m.settle(cfg.get('run', 'layer1'), { kills: 30, cleared: true, time: 90 });
  assert.equal(res.firstClear, true);
  assert.ok(res.characters.includes('suguang'), '溯光应该解锁');
  assert.equal(m.ownsCharacter(cfg.get('player', 'suguang')), true);
  assert.equal(m.isLayerUnlocked(cfg.get('run', 'layer2')), true);
  assert.equal(m.isLayerUnlocked(cfg.get('run', 'layer3')), false);
});

test('结算：击杀 + 通关奖励入账，拾贝天赋加成生效', () => {
  const { cfg, meta: m } = meta();
  const run = cfg.get('run', 'layer1');
  const coins0 = m.data.coins;
  const r1 = m.settle(run, { kills: 10, cleared: false, time: 40 });
  assert.equal(r1.coins, 10 * run.reward.killCoins);
  assert.equal(r1.xiyu, 0);
  assert.equal(m.data.coins, coins0 + r1.coins);

  m.data.talents.shibei = 2; // +10% 潮币
  const r2 = m.settle(run, { kills: 10, cleared: true, time: 90 });
  const raw = 10 * run.reward.killCoins + run.reward.clearCoins;
  assert.equal(r2.coins, Math.round(raw * 1.1));
  assert.equal(r2.xiyu, run.reward.clearXiyu);
});

test('结算：通关第 3 层达成成就「雾中行者」并奖励 40 潮晶', () => {
  const { cfg, meta: m } = meta();
  m.data.cleared = 2;
  const crystal0 = m.data.crystal;
  const r = m.settle(cfg.get('run', 'layer3'), { kills: 50, cleared: true, time: 150 });
  // 第六包成就扩展：同局还会达成初入秘境/破层者
  assert.ok(r.achievements.includes('wuzhongxingzhe'));
  assert.equal(r.crystal, 40 + 10 + 20);
  assert.equal(m.data.crystal, crystal0 + r.crystal);
  // 衔霜还要累计 1000 击杀
  assert.equal(m.ownsCharacter(cfg.get('player', 'xianshuang')), false);
  m.data.totalKills = 1000;
  assert.equal(m.ownsCharacter(cfg.get('player', 'xianshuang')), true);
  // 永夜行者依赖无尽模式，本地阶段拿不到
  assert.equal(m.ownsCharacter(cfg.get('player', 'beiming')), false);
});

test('存档：写入后能读回；损坏 / 版本不符退回新存档', () => {
  const store = memoryStore();
  const cfg = loadConfig();
  const m = new Meta(cfg, store);
  m.data.coins = 1234;
  m.save();
  const again = new Meta(cfg, store);
  assert.equal(again.data.coins, 1234);

  store.setItem(SAVE_KEY, '{不是 JSON');
  assert.equal(new Meta(cfg, store).data.coins, 500);
  store.setItem(SAVE_KEY, JSON.stringify({ version: 999, coins: 1 }));
  assert.equal(new Meta(cfg, store).data.coins, 500);
  // 字段缺失用默认值补
  store.setItem(SAVE_KEY, JSON.stringify({ version: 1, coins: 77 }));
  const partial = new Meta(cfg, store);
  assert.equal(partial.data.coins, 77);
  assert.equal(partial.data.crystal, 200);
});

test('选中：出战角色 / 关卡必须已解锁，写入存档；存档被改坏时回落', () => {
  const { cfg, meta: m } = meta();
  // 默认选中
  assert.equal(m.selectedCharRow().id, 'axi');
  assert.equal(m.selectedLayerRow().id, 'layer1');

  // 未解锁不能选
  assert.equal(m.selectChar('lingxi').ok, false);
  assert.equal(m.selectLayer('layer2').ok, false);
  assert.equal(m.data.selectedChar, 'axi');

  // 买下聆汐后可选
  m.data.crystal = 200;
  assert.equal(m.buyCharacter('lingxi').ok, true);
  assert.equal(m.selectChar('lingxi').ok, true);
  assert.equal(m.selectedCharRow().id, 'lingxi');

  // 通关第 1 层后可选第 2 层
  m.settle(cfg.get('run', 'layer1'), { kills: 5, cleared: true, time: 90 });
  assert.equal(m.selectLayer('layer2').ok, true);
  assert.equal(m.selectedLayerRow().id, 'layer2');

  // 存档里塞一个不存在的 id：读档回落，不崩
  m.data.selectedChar = 'no_such_char';
  m.data.selectedLayer = 'no_such_layer';
  assert.equal(m.selectedCharRow().id, 'axi');
  assert.equal(m.selectedLayerRow().id, 'layer1');

  // 短文案（卡片用）覆盖四类
  assert.equal(m.unlockShort(cfg.get('player', 'axi').unlock), '');
  assert.equal(m.unlockShort(cfg.get('player', 'suguang').unlock), '通关第 1 层');
  assert.equal(m.unlockShort(cfg.get('player', 'beiming').unlock), '永夜行者');
  assert.equal(m.unlockShort(cfg.get('player', 'xianshuang').unlock), '雾中行者 + 击杀 1000');
  assert.equal(m.unlockShort(cfg.get('player', 'lingxi').unlock), '198 潮晶');
});
