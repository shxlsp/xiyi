#!/usr/bin/env node
// 无头模拟入口（方案 5.4）：不开引擎，直接跑领域层，看战斗数值。
//
// 用法:
//   node tools/headless/run.mjs [--seconds 60] [--seed 42] [--runs 1] [--bot kite|orbit|idle]
//                               [--player axi] [--layer layer1] [--matrix]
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

function parseArgs(argv) {
  const opt = { seconds: 60, seed: 42, runs: 1, bot: 'kite', player: 'axi', layer: 'layer1', matrix: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seconds') opt.seconds = Number(argv[++i]);
    else if (a === '--seed') opt.seed = Number(argv[++i]);
    else if (a === '--runs') opt.runs = Number(argv[++i]);
    else if (a === '--bot') opt.bot = argv[++i];
    else if (a === '--player') opt.player = argv[++i];
    else if (a === '--layer') opt.layer = argv[++i];
    else if (a === '--matrix') opt.matrix = true;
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

  // kite：贴身的敌人逃开，否则去捡宝石，再否则回中心
  let nearest = null;
  let best = Infinity;
  let gem = null;
  let gemD = Infinity;
  for (const e of world.entities) {
    if (!e.alive) continue;
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    if (e.kind === 'enemy' && d < best) { best = d; nearest = e; }
    if (e.kind === 'pickup' && d < gemD) { gemD = d; gem = e; }
  }
  // 近战角色走「打一下退一步」：冷却好了贴上去，挥完就退开
  const w = world.cfg.get('player', p.refId).weapon;
  const melee = w.kind === 'melee';

  let mx = 0;
  let my = 0;
  if (melee && nearest) {
    const ready = p.cooldown <= 0.05;
    const reach = w.range * 0.85;
    if (ready && best > reach) {
      mx = nearest.x - p.x;
      my = nearest.y - p.y;
    } else if (!ready && best < w.range + 30) {
      mx = p.x - nearest.x;
      my = p.y - nearest.y;
    }
  } else if (nearest && best < 150) {
    // 贴身的敌人逃开
    mx = p.x - nearest.x;
    my = p.y - nearest.y;
  } else if (gem) {
    mx = gem.x - p.x;
    my = gem.y - p.y;
  } else if (nearest) {
    // 没宝石、身边也安全：主动靠近最近敌人，把它拉进武器射程
    mx = nearest.x - p.x;
    my = nearest.y - p.y;
  } else {
    mx = -p.x;
    my = -p.y;
  }
  const len = Math.hypot(mx, my);
  if (len < 0.001) return { moveX: 0, moveY: 0 };
  return { moveX: mx / len, moveY: my / len };
}

export function runOne(cfg, seed, seconds, mode, playerId = 'axi', layerId = 'layer1', mods = {}) {
  const world = new World(cfg, seed, layerId, playerId, mods);
  const step = 1 / cfg.get('core', 'core').logicHz;
  // 多给 1 秒余量：步长累加有浮点误差，正好停在 duration 前一步会判不出 timeout
  // 配了潮主的层：层末刷潮主，击杀才通关，所以额外给一段 Boss 战时间
  const run = cfg.get('run', layerId);
  const bossExtra = run.boss ? 150 : 0;
  const steps = Math.round((seconds + bossExtra) / step) + Math.round(1 / step);
  // 技能三选一策略：强化 > 新技能 > 随机（默认）；none = 不选（会一直卡住，仅用于对照）
  const pick = mode === 'none' ? null : mode;
  let offers = 0;
  for (let i = 0; i < steps && !world.ended; i++) {
    const inp = botInput(world, mode, world.time);
    world.input.moveX = inp.moveX;
    world.input.moveY = inp.moveY;
    world.step(step);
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
    entities: world.entities.length,
    offers,
    skills: world.skills.actives.length + world.skills.passives.length,
    boss: world.bossSpawned,
    bossKilled: world.cleared,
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
    for (const layer of layers) {
      const dur = cfg.get('run', layer).duration;
      for (const player of players) {
        let clears = 0;
        let kills = 0;
        let level = 0;
        let time = 0;
        let taken = 0;
        for (let i = 0; i < opt.runs; i++) {
          const r = runOne(cfg, opt.seed + i, dur, opt.bot, player, layer);
          if (r.result === 'timeout') clears++;
          kills += r.kills;
          level += r.level;
          time += r.time;
          taken += r.damageTaken;
        }
        rows.push({
          layer,
          player,
          clear: `${clears}/${opt.runs}`,
          time: +(time / opt.runs).toFixed(0),
          kills: +(kills / opt.runs).toFixed(0),
          level: +(level / opt.runs).toFixed(1),
          taken: +(taken / opt.runs).toFixed(0),
        });
      }
    }
    console.table(rows);
    process.exit(0);
  }

  const rows = [];
  for (let i = 0; i < opt.runs; i++) {
    rows.push(runOne(cfg, opt.seed + i, opt.seconds, opt.bot, opt.player, opt.layer));
  }
  console.log(`bot=${opt.bot} player=${opt.player} layer=${opt.layer} seconds=${opt.seconds} runs=${opt.runs}`);
  console.table(rows);
  const avg = (k) => (rows.reduce((s, r) => s + r[k], 0) / rows.length).toFixed(1);
  console.log(`平均：击杀 ${avg('kills')} · 等级 ${avg('level')} · 输出 ${avg('damageDealt')} · 承伤 ${avg('damageTaken')} · 命中率 ${(rows.reduce((s, r) => s + (r.shots ? r.hits / r.shots : 0), 0) / rows.length * 100).toFixed(0)}%`);
}
