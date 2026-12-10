#!/usr/bin/env node
// 刷怪节奏标定（无头）：对每一层扫一遍 spawn 参数，看通关率。
//
// 为什么需要：GDD 7.1 的层系数是按「技能 + 装备 + 天赋」的角色强度设计的，
// 技能系统接入前必须重新标定刷怪节奏，否则第 2 层起必崩。
//
// 用法: node tools/headless/tune.mjs [--runs 8] [--seed 100] [--layers layer1,layer2]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, runOne } from './run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const opt = { runs: 8, seed: 100, layers: null, players: ['axi', 'shijiao', 'chenchao', 'lingxi'] };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--runs') opt.runs = Number(process.argv[++i]);
  else if (a === '--seed') opt.seed = Number(process.argv[++i]);
  else if (a === '--layers') opt.layers = process.argv[++i].split(',');
  else if (a === '--players') opt.players = process.argv[++i].split(',');
}

const cfg = loadConfig();
const layers = opt.layers || cfg.table('run').map((r) => r.id);
// 每层试的节奏：interval 秒 / batch / maxAlive
const GRID = [
  { interval: 2.0, batch: 2, maxAlive: 10 },
  { interval: 2.5, batch: 2, maxAlive: 10 },
  { interval: 3.0, batch: 2, maxAlive: 9 },
  { interval: 3.5, batch: 2, maxAlive: 9 },
  { interval: 4.0, batch: 2, maxAlive: 8 },
  { interval: 5.0, batch: 2, maxAlive: 8 },
  { interval: 6.0, batch: 2, maxAlive: 7 },
  { interval: 8.0, batch: 2, maxAlive: 6 },
  { interval: 10.0, batch: 2, maxAlive: 6 },
  { interval: 8.0, batch: 1, maxAlive: 5 },
  { interval: 6.0, batch: 1, maxAlive: 5 },
  { interval: 5.0, batch: 1, maxAlive: 4 },
  { interval: 4.0, batch: 1, maxAlive: 4 },
];

const rows = [];
for (const layer of layers) {
  const run = cfg.get('run', layer);
  const base = { ...run.spawn };
  for (const g of GRID) {
    run.spawn = { ...base, ...g };
    let clears = 0;
    let total = 0;
    let kills = 0;
    const per = [];
    for (const player of opt.players) {
      let c = 0;
      for (let i = 0; i < opt.runs; i++) {
        const r = runOne(cfg, opt.seed + i, run.duration, 'kite', player, layer);
        total++;
        kills += r.kills;
        if (r.result === 'timeout') { c++; clears++; }
      }
      per.push(`${player}:${c}/${opt.runs}`);
    }
    rows.push({
      layer,
      interval: g.interval,
      maxAlive: g.maxAlive,
      clear: `${clears}/${total}`,
      kills: +(kills / total).toFixed(0),
      detail: per.join(' '),
    });
  }
  run.spawn = base;
}
console.table(rows);
