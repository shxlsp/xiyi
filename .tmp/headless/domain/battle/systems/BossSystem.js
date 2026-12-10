"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BossSystem = void 0;
const Entity_1 = require("../Entity");
const TelegraphSystem_1 = require("./TelegraphSystem");
/** 阶段切换的生命比例阈值 */
const PHASE_AT = [0.66, 0.33];
/** 第一次出招的延迟（秒）与同批招式的错开间隔 */
const FIRST_CAST = 1.6;
const CAST_STAGGER = 0.9;
class BossSystem {
    constructor() {
        this.name = 'boss';
    }
    update(world, dt) {
        this.schedule(world);
        this.cast(world, dt);
        this.dash(world, dt);
        this.phase(world);
        this.hpLoss(world);
    }
    // ───────── 刷新 ─────────
    /** 潮孽按 run.elites 时刻表刷；层末（time ≥ duration）刷潮主，之后不再按时间结束。 */
    schedule(world) {
        const run = world.run;
        const elites = run.elites;
        if (elites) {
            while (world.eliteIdx < elites.length && world.time >= elites[world.eliteIdx].at) {
                const item = elites[world.eliteIdx];
                world.eliteIdx++;
                this.spawnElite(world, item.id);
            }
        }
        if (run.boss && !world.bossSpawned && world.time >= run.duration) {
            world.bossSpawned = true;
            const b = world.spawnEnemy(run.boss);
            if (b) {
                world.boss = b;
                world.events.emit('BossSpawned', { id: b.id, refId: b.refId, name: world.cfg.get('enemy', b.refId).name });
            }
        }
    }
    /** 刷一只潮孽（双生潮灵一次刷 2 只）。 */
    spawnElite(world, id) {
        const row = world.cfg.get('enemy', id);
        const n = row.spawnCount || 1;
        for (let i = 0; i < n; i++) {
            const e = world.spawnEnemy(id);
            if (!e)
                continue;
            // 一次刷多只时把同伴错开一点
            if (i > 0)
                world.push(e, 70, 40);
            world.events.emit('EliteSpawned', { id: e.id, refId: id, name: row.name });
        }
    }
    // ───────── 招式 ─────────
    cast(world, dt) {
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive || e.tier === 'minion')
                continue;
            if (e.busyT > 0)
                e.busyT -= dt;
            if (e.invulnT > 0)
                e.invulnT -= dt;
            const cds = e.moveCds;
            for (let k = 0; k < cds.length; k++)
                if (cds[k] > 0)
                    cds[k] -= dt;
            // 冻结 / 眩晕 / 前摇 / 冲撞中不出招
            if (e.freezeTime > 0 || e.stunTime > 0 || e.busyT > 0 || e.dashLeft > 0)
                continue;
            const row = world.cfg.get('enemy', e.refId);
            const moves = row.moves;
            if (!moves)
                continue;
            for (let k = 0; k < moves.length; k++) {
                const m = moves[k];
                if (m.phase > e.phase || cds[k] > 0)
                    continue;
                cds[k] = m.cd;
                this.castMove(world, e, m, 0);
                break;
            }
        }
    }
    /** 释放一次招式；count > 1 时按 interval 错开连发。 */
    castMove(world, e, m, nth) {
        const p = world.player;
        if (!p || !e.alive)
            return;
        const warn = m.warn === undefined ? 0.6 : m.warn;
        const dmg = m.dmg || 0;
        const ang = Math.atan2(p.y - e.y, p.x - e.x);
        const count = m.count || 1;
        if (nth === 0) {
            e.busyT = Math.max(e.busyT, warn + 0.25);
            (0, Entity_1.playAction)(e, 'attack', warn);
        }
        if (nth < count - 1) {
            const next = nth + 1;
            world.after(m.interval === undefined ? 0.5 : m.interval, () => {
                if (e.alive)
                    this.castMove(world, e, m, next);
            });
        }
        switch (m.kind) {
            case 'circle': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'circle', warn, dmg);
                tg.r = m.radius || 120;
                tg.follow = true;
                world.telegraphs.push(tg);
                break;
            }
            case 'circleAt': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'circle', warn, dmg);
                tg.r = m.radius || 70;
                if (m.at === 'player') {
                    tg.x = p.x;
                    tg.y = p.y;
                }
                else {
                    const a = world.rng.range(0, Math.PI * 2);
                    const d = world.rng.range(0, m.spread || 300);
                    const ar = world.arena;
                    tg.x = Math.max(ar.minX + tg.r, Math.min(ar.maxX - tg.r, p.x + Math.cos(a) * d));
                    tg.y = Math.max(ar.minY + tg.r, Math.min(ar.maxY - tg.r, p.y + Math.sin(a) * d));
                }
                world.telegraphs.push(tg);
                break;
            }
            case 'arc': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'arc', warn, dmg);
                tg.r = m.radius || 100;
                tg.arc = m.arc || 1;
                tg.ang = ang;
                tg.follow = true;
                world.telegraphs.push(tg);
                break;
            }
            case 'line': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'bar', warn, dmg);
                tg.len = m.len || 500;
                tg.width = m.width || 80;
                tg.ang = ang;
                world.telegraphs.push(tg);
                break;
            }
            case 'dash': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'bar', warn, dmg);
                tg.len = m.len || 420;
                tg.width = m.width || 70;
                tg.ang = ang;
                tg.dash = true;
                tg.dashSpeed = m.speed || 620;
                tg.dashStun = m.stunOnWall || 0;
                world.telegraphs.push(tg);
                break;
            }
            case 'volley':
                this.volley(world, e, m, ang, warn);
                break;
            case 'summon': {
                const n = m.n || 3;
                world.after(warn, () => {
                    if (!e.alive)
                        return;
                    for (let i = 0; i < n; i++) {
                        const s = world.spawnEnemyAt(m.enemy, e.x, e.y, 60 + i * 22);
                        if (s && i > 0) {
                            const a = (i / n) * Math.PI * 2;
                            world.push(s, Math.cos(a) * 60, Math.sin(a) * 60);
                        }
                    }
                });
                break;
            }
            case 'summonElite': {
                const n = m.n || 1;
                const pool = world.cfg.table('enemy').filter((r) => r.tier === 'elite');
                world.after(warn, () => {
                    if (!e.alive || pool.length === 0)
                        return;
                    for (let i = 0; i < n; i++) {
                        const pick = pool[world.rng.int(0, pool.length - 1)];
                        world.spawnEnemy(pick.id);
                    }
                });
                break;
            }
            case 'zone': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'circle', warn, 0);
                tg.r = m.radius || 120;
                tg.color = 'green';
                tg.zoneLife = m.life || 5;
                tg.zoneDps = m.dps || 10;
                tg.x = p.x;
                tg.y = p.y;
                world.telegraphs.push(tg);
                break;
            }
            case 'safeZone': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'circle', warn, 0);
                tg.r = m.radius || 160;
                tg.color = 'green';
                tg.zoneLife = m.life || 6;
                tg.zoneDps = m.dps || 30;
                tg.safe = true;
                tg.x = p.x;
                tg.y = p.y;
                world.telegraphs.push(tg);
                break;
            }
            case 'split':
                this.split(world, e, m, warn);
                break;
            case 'blink': {
                const a = world.rng.range(0, Math.PI * 2);
                const ar = world.arena;
                e.x = Math.max(ar.minX + e.radius, Math.min(ar.maxX - e.radius, p.x + Math.cos(a) * 200));
                e.y = Math.max(ar.minY + e.radius, Math.min(ar.maxY - e.radius, p.y + Math.sin(a) * 200));
                e.px = e.x;
                e.py = e.y;
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'circle', warn, dmg);
                tg.r = m.radius || 110;
                tg.follow = true;
                world.telegraphs.push(tg);
                break;
            }
            case 'submerge':
                e.invulnT = m.dur || 3;
                e.busyT = m.dur || 3;
                (0, Entity_1.setBaseAction)(e, 'idle');
                break;
            case 'pull': {
                const tg = (0, TelegraphSystem_1.makeTelegraph)(world.nextFxId(), e, 'circle', warn, dmg);
                tg.r = m.radius || 260;
                tg.color = 'white';
                tg.zoneLife = m.dur || 1.5;
                tg.pullForce = m.force || 180;
                world.telegraphs.push(tg);
                break;
            }
            case 'curse':
                world.after(warn, () => {
                    const pl = world.player;
                    if (!pl || !pl.alive)
                        return;
                    pl.curseT = m.dur || 5;
                    pl.curseCdr = m.cdrPct || 0.5;
                    world.events.emit('PlayerCursed', { dur: pl.curseT, cdrPct: pl.curseCdr });
                });
                break;
            case 'rest':
                e.busyT = m.dur || 4;
                (0, Entity_1.setBaseAction)(e, 'idle');
                break;
            default:
                break;
        }
    }
    /** 弹幕：ring 环形 / fan 扇形 / aimed 瞄准连发；hover 秒悬停后飞出。 */
    volley(world, e, m, ang, warn) {
        const n = m.bullets || 6;
        const speed = m.bulletSpeed || 240;
        const hover = m.hover || 0;
        const pattern = m.pattern || 'ring';
        const spread = m.spreadAngle !== undefined ? m.spreadAngle : (m.spread || 0.6);
        world.after(warn, () => {
            if (!e.alive)
                return;
            for (let i = 0; i < n; i++) {
                let a = ang;
                if (pattern === 'ring')
                    a = (i / n) * Math.PI * 2;
                else if (n > 1)
                    a = ang - spread / 2 + (spread * i) / (n - 1);
                const b = world.spawnBullet(m.bulletId, e, a, 1);
                b.atk = m.dmg || e.atk;
                b.mult = 1;
                if (hover > 0) {
                    b.vx = 0;
                    b.vy = 0;
                    const vx = Math.cos(a) * speed;
                    const vy = Math.sin(a) * speed;
                    world.after(hover, () => {
                        if (!b.alive)
                            return;
                        b.vx = vx;
                        b.vy = vy;
                    });
                }
            }
        });
    }
    /** 分裂：克隆体与本体共享血量（world.hpGroups）。 */
    split(world, e, m, warn) {
        const clones = m.clones || 2;
        world.after(warn, () => {
            if (!e.alive)
                return;
            const gid = world.nextHpGroup();
            const group = { hp: e.hp, maxHp: e.maxHp, members: [e] };
            world.hpGroups.set(gid, group);
            e.hpGroup = gid;
            for (let i = 0; i < clones; i++) {
                const c = world.spawnEnemyAt(e.refId, e.x, e.y, 0);
                if (!c)
                    continue;
                c.hpGroup = gid;
                c.maxHp = e.maxHp;
                c.hp = e.hp;
                c.viewScale = 0.7;
                c.tier = 'minion';
                c.moveCds = [];
                c.phase = 0;
                const a = (i / clones) * Math.PI * 2 + 0.6;
                world.push(c, Math.cos(a) * 150, Math.sin(a) * 150);
                group.members.push(c);
            }
        });
    }
    // ───────── 冲撞 ─────────
    dash(world, dt) {
        const p = world.player;
        const list = world.entities;
        const ar = world.arena;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive || e.dashLeft <= 0)
                continue;
            if (e.freezeTime > 0 || e.stunTime > 0) {
                e.dashLeft = 0;
                continue;
            }
            const sp = Math.sqrt(e.dashVx * e.dashVx + e.dashVy * e.dashVy);
            const stepLen = sp * dt;
            const nx = e.x + e.dashVx * dt;
            const ny = e.y + e.dashVy * dt;
            const hitWall = nx < ar.minX + e.radius || nx > ar.maxX - e.radius || ny < ar.minY + e.radius || ny > ar.maxY - e.radius;
            e.x = Math.max(ar.minX + e.radius, Math.min(ar.maxX - e.radius, nx));
            e.y = Math.max(ar.minY + e.radius, Math.min(ar.maxY - e.radius, ny));
            e.dashLeft -= stepLen;
            (0, Entity_1.setBaseAction)(e, 'move');
            if (p && p.alive && !e.dashHit) {
                const dx = p.x - e.x;
                const dy = p.y - e.y;
                const touch = e.radius + p.radius;
                if (dx * dx + dy * dy <= touch * touch) {
                    e.dashHit = true;
                    world.damage.resolve(world, null, e, p, e.dashDmg, e.dashVx, e.dashVy);
                }
            }
            if (hitWall || e.dashLeft <= 0) {
                e.dashLeft = 0;
                if (hitWall && e.dashStun > 0) {
                    world.status.stun(e, e.dashStun);
                    e.busyT = Math.max(e.busyT, e.dashStun);
                }
            }
        }
    }
    // ───────── 阶段 / 损失生命召唤 ─────────
    phase(world) {
        const b = world.boss;
        if (!b || !b.alive)
            return;
        const ratio = b.hp / b.maxHp;
        let target = 0;
        for (let i = 0; i < PHASE_AT.length; i++)
            if (ratio <= PHASE_AT[i])
                target = i + 1;
        if (target <= b.phase)
            return;
        b.phase = target;
        b.invulnT = 1;
        (0, Entity_1.playAction)(b, 'phase', 1);
        // 切阶段：清敌方弹幕 + 掉一条治疗鱼（GDD 7.4）
        world.clearHostileBullets();
        world.dropPickup('heal_fish', b.x, b.y);
        for (let i = 0; i < b.moveCds.length; i++)
            b.moveCds[i] = Math.min(b.moveCds[i], 1.2);
        world.events.emit('BossPhase', { id: b.id, phase: target, x: b.x, y: b.y });
    }
    hpLoss(world) {
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive || e.tier !== 'boss')
                continue;
            const row = world.cfg.get('enemy', e.refId);
            const cfg = row.hpLossSummon;
            if (!cfg)
                continue;
            const lost = 1 - e.hp / e.maxHp;
            const should = Math.floor(lost / cfg.everyPct);
            if (should <= e.hpLossCount)
                continue;
            e.hpLossCount = should;
            for (let k = 0; k < cfg.n; k++)
                world.spawnEnemyAt(cfg.enemy, e.x, e.y, 80);
        }
    }
}
exports.BossSystem = BossSystem;
