#!/usr/bin/env node
// 无头模拟入口（方案 5.4）：不开引擎，直接跑领域层，看战斗数值。
//
// 用法:
//   node tools/headless/run.mjs [--seconds 60] [--seed 42] [--runs 1] [--bot kite|orbit|idle]
//                               [--player axi] [--layer layer1] [--matrix] [--endless]
// --endless：无尽模式（第四包），--seconds 为模拟时长上限，输出波次/纪录
// 先跑 node tools/headless/build.mjs（或 npm run headless:build）。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const outDir = path.join(root, '.tmp/headless');

const { World } = require(path.join(outDir, 'domain/battle/World.js'));
const { ConfigManager } = require(path.join(outDir, 'data/ConfigManager.js'));
const { inside } = require(path.join(outDir, 'domain/battle/systems/TelegraphSystem.js'));

function parseArgs(argv) {
  const opt = { seconds: 60, seed: 42, runs: 1, bot: 'kite', player: 'axi', layer: 'layer1', matrix: false, endless: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seconds') opt.seconds = Number(argv[++i]);
    else if (a === '--seed') opt.seed = Number(argv[++i]);
    else if (a === '--runs') opt.runs = Number(argv[++i]);
    else if (a === '--bot') opt.bot = argv[++i];
    else if (a === '--player') opt.player = argv[++i];
    else if (a === '--layer') opt.layer = argv[++i];
    else if (a === '--matrix') opt.matrix = true;
    else if (a === '--endless') opt.endless = true;
  }
  return opt;
}

export function loadConfig() {
  const dir = path.join(root, 'game/assets/resources/data');
  const cfg = new ConfigManager();
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.json')) continue;
    cfg.register(path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  }
  cfg.validate();
  return cfg;
}

/** bot 玩家（方案 5.4.1）：够用就行，重点是让战斗跑起来、数值能看。 */
export function botInput(world, mode, t) {
  const p = world.player;
  if (!p) return { moveX: 0, moveY: 0 };

  if (mode === 'idle') return { moveX: 0, moveY: 0 };

  if (mode === 'orbit') {
    // 绕圈走：验证位移与边界
    const a = t * 1.2;
    return { moveX: Math.cos(a), moveY: Math.sin(a) };
  }

  // 预警规避（最高优先级）：站在预警形状内朝圈外跑；安全区（safe）反之朝圈内跑。
  // 判定复用领域层 inside()，与结算口径一致；只躲还没触发的预警与持续伤害区。
  for (const tg of world.telegraphs) {
    if (tg.done) continue;
    const inShape = inside(tg, p.x, p.y, p.radius);
    if (tg.safe) {
      if (!inShape && tg.fired) {
        const dx = tg.x - p.x;
        const dy = tg.y - p.y;
        const len = Math.hypot(dx, dy) || 1;
        return { moveX: dx / len, moveY: dy / len };
      }
      continue;
    }
    if (!inShape) continue;
    if (tg.shape === 'bar') {
      // 长条：沿垂直方向出圈（选离中心线近的一侧）
      const c = Math.cos(tg.ang);
      const sn = Math.sin(tg.ang);
      const perp = -(p.x - tg.x) * sn + (p.y - tg.y) * c;
      const side = perp >= 0 ? 1 : -1;
      return { moveX: -sn * side, moveY: c * side };
    }
    // circle / arc：背离圆心
    let dx = p.x - tg.x;
    let dy = p.y - tg.y;
    if (Math.hypot(dx, dy) < 1) { dx = 1; dy = 0; }
    const len = Math.hypot(dx, dy);
    return { moveX: dx / len, moveY: dy / len };
  }

  // 弹幕规避：敌方弹贴近且朝自己飞时垂直闪开（真人看弹幕走位，bot 同口径）
  for (const b of world.entities) {
    if (b.kind !== 'bullet' || !b.hostile || !b.alive) continue;
    const dx = p.x - b.x;
    const dy = p.y - b.y;
    const d = Math.hypot(dx, dy);
    if (d > 170 || d < 1) continue;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp < 1) continue;
    const toward = (b.vx * dx + b.vy * dy) / (sp * d);
    if (toward < 0.75) continue;
    const side = (b.vx * dy - b.vy * dx) >= 0 ? 1 : -1;
    return { moveX: (-b.vy / sp) * side, moveY: (b.vx / sp) * side };
  }

  // kite：贴身的敌人逃开，否则去捡宝石，再否则回中心
  let nearest = null;
  let best = Infinity;
  let gem = null;
  let gemD = Infinity;
  let heal = null;
  let healD = Infinity;
  for (const e of world.entities) {
    if (!e.alive) continue;
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    if (e.kind === 'enemy' && d < best) { best = d; nearest = e; }
    if (e.kind === 'pickup' && d < gemD) { gemD = d; gem = e; }
    if (e.kind === 'pickup' && e.refId === 'heal_fish' && d < healD) { healD = d; heal = e; }
  }
  // 近战角色走「打一下退一步」：冷却好了贴上去，挥完就退开
  const w = world.cfg.get('player', p.refId).weapon;
  const melee = w.kind === 'melee';

  // 篝火：低血时去最近的可用篝火回血（大世界休息点）
  let fire = null;
  let fireD = Infinity;
  for (const f of world.campfires) {
    if (f.budget <= 0) continue;
    const d = Math.hypot(f.x - p.x, f.y - p.y);
    if (d < fireD) { fireD = d; fire = f; }
  }

  let mx = 0;
  let my = 0;
  if (heal && p.hp < p.maxHp * 0.7) {
    // 半血以下优先吃治疗鱼
    mx = heal.x - p.x;
    my = heal.y - p.y;
  } else if (fire && p.hp < p.maxHp * 0.85 && fireD < 1500) {
    if (fireD < fire.radius * 0.7 && (!nearest || best > 110)) {
      return { moveX: 0, moveY: 0 }; // 站在篝火里回血
    }
    mx = fire.x - p.x;
    my = fire.y - p.y;
  } else if (melee && nearest) {
    const ready = p.cooldown <= 0.05;
    const reach = w.range * 0.85;
    if (ready && best > reach) {
      mx = nearest.x - p.x;
      my = nearest.y - p.y;
    } else if (!ready && best < w.range + 30) {
      // 近战绕圈：挥完不直退，贴身切向绕行（躲接触与正面招式，同时保持在射程边缘）
      const dx = p.x - nearest.x;
      const dy = p.y - nearest.y;
      const d = Math.hypot(dx, dy) || 1;
      mx = (-dy / d) * 0.85 + (dx / d) * 0.45;
      my = (dx / d) * 0.85 + (dy / d) * 0.45;
    } else if (ready && best <= reach) {
      // 已在射程内等挥击：切向走位不停步（翼能充能 + 躲接触）
      const dx = p.x - nearest.x;
      const dy = p.y - nearest.y;
      const d = Math.hypot(dx, dy) || 1;
      mx = -dy / d;
      my = dx / d;
    }
  } else if (nearest && best < 150) {
    // 贴身的敌人逃开
    mx = p.x - nearest.x;
    my = p.y - nearest.y;
  } else if (gem && gemD < 700) {
    mx = gem.x - p.x;
    my = gem.y - p.y;
  } else if (nearest) {
    // 没宝石、身边也安全：主动靠近最近敌人，把它拉进武器射程
    mx = nearest.x - p.x;
    my = nearest.y - p.y;
  } else if (Math.hypot(p.x, p.y) > 800) {
    // 大世界：没事做时别贴边，往中心回
    mx = -p.x;
    my = -p.y;
  } else {
    // 原地绕圈保持移动（翼能充能）
    const a = t * 1.2;
    return { moveX: Math.cos(a), moveY: Math.sin(a) };
  }
  const len = Math.hypot(mx, my);
  if (len < 0.001) return { moveX: 0, moveY: 0 };
  return { moveX: mx / len, moveY: my / len };
}

export function runOne(cfg, seed, seconds, mode, playerId = 'axi', layerId = 'layer1', mods = {}, options = {}) {
  const world = new World(cfg, seed, layerId, playerId, mods, options);
  const step = 1 / cfg.get('core', 'core').logicHz;
  // 多给 1 秒余量：步长累加有浮点误差，正好停在 duration 前一步会判不出 timeout
  // 配了潮主的层：层末刷潮主，击杀才通关，所以额外给一段 Boss 战时间
  const run = cfg.get('run', layerId);
  const bossExtra = (!options.endless && run.boss) ? 150 : 0;
  const steps = Math.round((seconds + bossExtra) / step) + Math.round(1 / step);
  // 技能三选一策略：强化 > 新技能 > 随机（默认）；none = 不选（会一直卡住，仅用于对照）
  const pick = mode === 'none' ? null : mode;
  let offers = 0;
  // 深层独立模拟要补齐「前面层攒的技能」：真实一局技能跨层携带，
  // startLevel 补偿只给了攻防数值。按每级一张卡预发并自动选，否则深层难度被高估。
  if (pick !== null) {
    for (let i = 1; i < run.startLevel; i++) world.queueOffer(null);
    while (world.pendingLevelUps > 0 || world.pendingChoice) {
      if (!world.pendingChoice) world.step(step);
      if (world.pendingChoice) { offers++; world.autoChoose(); }
    }
  }
  for (let i = 0; i < steps && !world.ended; i++) {
    const inp = botInput(world, mode, world.time);
    world.input.moveX = inp.moveX;
    world.input.moveY = inp.moveY;
    world.step(step);
    // 休息三选一（第四包）：bot 默认选回血，不卡死
    if (world.pendingRestChoice) world.autoChooseRest();
    if (world.pendingChoice && pick !== null) {
      offers++;
      world.autoChoose();
    }
  }
  const p = world.player;
  return {
    seed,
    time: +world.time.toFixed(2),
    ended: world.ended,
    result: world.result,
    hp: p ? Math.round(p.hp) : 0,
    maxHp: p ? p.maxHp : 0,
    level: world.stats.level,
    xp: world.stats.xp,
    kills: world.stats.kills,
    spawned: world.stats.spawned,
    shots: world.stats.shots,
    hits: world.stats.hits,
    pickups: world.stats.pickups,
    damageDealt: world.stats.damageDealt,
    damageTaken: world.stats.damageTaken,
    healTaken: Math.round(world.stats.healTaken),
    wingFlaps: world.wing.flaps,
    entities: world.entities.length,
    offers,
    skills: world.skills.actives.length + world.skills.passives.length,
    boss: world.bossSpawned,
    bossKilled: world.cleared,
    wave: world.endlessWave,
    endlessRecord: options.endless ? world.endlessRecord() : null,
    analytics: world.analytics(),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opt = parseArgs(process.argv.slice(2));
  const cfg = loadConfig();

  if (opt.matrix) {
    // 难度矩阵：每层 × 每个角色跑 opt.runs 局，输出通关率与平均数据（调 spawn 节奏用）
    const layers = cfg.table('run').map((r) => r.id);
    const players = cfg.table('player').map((r) => r.id);
    const rows = [];
    const srcByLayer = {};
    for (const layer of layers) {
      const healSrc = {};
      const dmgSrc = {};
      srcByLayer[layer] = { healSrc, dmgSrc };
      const dur = cfg.get('run', layer).duration;
      for (const player of players) {
        let clears = 0;
        let kills = 0;
        let level = 0;
        let time = 0;
        let taken = 0;
        let healed = 0;
        for (let i = 0; i < opt.runs; i++) {
          const r = runOne(cfg, opt.seed + i, dur, opt.bot, player, layer);
          if (r.result === 'timeout') clears++;
          kills += r.kills;
          level += r.level;
          time += r.time;
          taken += r.damageTaken;
          healed += r.healTaken;
          for (const k in r.analytics.healBySource) healSrc[k] = (healSrc[k] || 0) + r.analytics.healBySource[k] / opt.runs;
          for (const k in r.analytics.damageBySource) dmgSrc[k] = (dmgSrc[k] || 0) + r.analytics.damageBySource[k] / opt.runs;
        }
        rows.push({
          layer,
          player,
          clear: `${clears}/${opt.runs}`,
          time: +(time / opt.runs).toFixed(0),
          kills: +(kills / opt.runs).toFixed(0),
          level: +(level / opt.runs).toFixed(1),
          taken: +(taken / opt.runs).toFixed(0),
          healed: +(healed / opt.runs).toFixed(0),
          ratio: healed > 0 ? +(taken / healed).toFixed(2) : '-',
        });
      }
    }
    console.table(rows);
    // 每层平均回血 / 掉血来源（第二包标定：掉血回血比 0.6–0.85）
    for (const layer of layers) {
      const agg = rows.filter((r) => r.layer === layer);
      const taken = agg.reduce((s2, r) => s2 + r.taken, 0) / agg.length;
      const healed = agg.reduce((s2, r) => s2 + r.healed, 0) / agg.length;
      const clear = agg.reduce((s2, r) => s2 + parseInt(r.clear), 0);
      console.log(`${layer} 通关 ${clear}/${agg.length * opt.runs} (${Math.round(clear / (agg.length * opt.runs) * 100)}%) 承伤 ${taken.toFixed(0)} 回血 ${healed.toFixed(0)} 比 ${(taken / Math.max(1, healed)).toFixed(2)}`);
      const fmt = (o) => Object.keys(o).sort((a, b) => o[b] - o[a]).map((k) => `${k}:${(o[k] / agg.length).toFixed(0)}`).join(' ');
      console.log(`  回血来源 ${fmt(srcByLayer[layer].healSrc)} | 掉血来源 ${fmt(srcByLayer[layer].dmgSrc)}`);
    }
    process.exit(0);
  }

  const rows = [];
  for (let i = 0; i < opt.runs; i++) {
    rows.push(runOne(cfg, opt.seed + i, opt.seconds, opt.bot, opt.player, opt.layer, {}, { endless: opt.endless }));
  }
  console.log(`bot=${opt.bot} player=${opt.player} layer=${opt.layer} seconds=${opt.seconds} runs=${opt.runs} endless=${opt.endless}`);
  console.table(rows);
  const avg = (k) => (rows.reduce((s, r) => s + r[k], 0) / rows.length).toFixed(1);
  console.log(`平均：击杀 ${avg('kills')} · 等级 ${avg('level')} · 输出 ${avg('damageDealt')} · 承伤 ${avg('damageTaken')} · 命中率 ${(rows.reduce((s, r) => s + (r.shots ? r.hits / r.shots : 0), 0) / rows.length * 100).toFixed(0)}%`);
}
