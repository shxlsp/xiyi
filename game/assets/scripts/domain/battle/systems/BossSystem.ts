// 潮孽（精英）与潮主（Boss）（工作流 D 段）：时刻表刷新 + 招式释放 + 冲撞 + 阶段转换。
//
// 设计口径：
//   · 招式全部数据驱动（enemy.moves），领域层只认 kind；伤害是绝对值（不乘层系数）。
//   · 潮孽的生命 / 伤害 / 移速乘层系数；潮主的生命是绝对值（GDD 7.4）。
//   · 所有会掉血的招式都先在 TelegraphSystem 注册预警（GDD 4.4 硬约束）。
//   · 潮主阶段：生命 66% / 33% 切阶段，切阶段时 1s 无敌 + 清敌方弹幕 + 掉治疗鱼。
//   · 潮主不受击退，冻结 / 眩晕时长减半（StatusSystem 里按 tier 处理）。
import type { CoreRow, EnemyMove, EnemyRow } from '../../../data/tables';
import { playAction, setBaseAction } from '../Entity';
import type { Entity } from '../Entity';
import type { System } from '../System';
import type { World } from '../World';
import { makeTelegraph } from './TelegraphSystem';
import type { Telegraph } from './TelegraphSystem';

/** 阶段切换的生命比例阈值 */
const PHASE_AT = [0.66, 0.33];
/** 第一次出招的延迟（秒）与同批招式的错开间隔 */
const FIRST_CAST = 1.6;
const CAST_STAGGER = 0.9;

export class BossSystem implements System {
    readonly name = 'boss';

    /** 全屏循环进行中的招式参数（entity id → move） */
    private cycleMoves = new Map<number, EnemyMove>();

    update (world: World, dt: number): void {
        this.schedule(world);
        this.cast(world, dt);
        this.cycle(world, dt);
        this.dash(world, dt);
        this.phase(world);
        this.hpLoss(world);
    }

    // ───────── 刷新 ─────────

    /**
     * 无尽模式调度（第四包）：波次随时间推进并发 EndlessWave；
     * 每 eliteEveryWaves 波刷一只潮孽（run.elites 轮换）、每 bossEveryWaves 波刷潮主（run.boss），
     * 同波只刷一次；潮主在场时不叠刷新潮主（等击杀后下一周期）。
     */
    private scheduleEndless (world: World): void {
        const ecfg = world.cfg.get<CoreRow>('core', 'core').endless;
        const wave = Math.floor(world.time / ecfg.waveSec) + 1;
        if (wave > world.endlessWave) {
            world.endlessWave = wave;
            world.events.emit('EndlessWave', { wave, time: world.time });
        }
        const run = world.run;
        if (wave > 1 && wave % ecfg.eliteEveryWaves === 0 && world.endlessEliteWave !== wave) {
            world.endlessEliteWave = wave;
            const elites = run.elites;
            if (elites && elites.length > 0) {
                const item = elites[world.endlessEliteIdx % elites.length];
                world.endlessEliteIdx++;
                this.spawnElite(world, item.id);
            }
        }
        if (run.boss && wave > 1 && wave % ecfg.bossEveryWaves === 0
            && world.endlessBossWave !== wave && !(world.boss && world.boss.alive)) {
            world.endlessBossWave = wave;
            world.bossSpawned = true;
            const b = world.spawnEnemy(run.boss);
            if (b) {
                world.boss = b;
                world.events.emit('BossSpawned', { id: b.id, refId: b.refId, name: world.cfg.get<EnemyRow>('enemy', b.refId).name });
            }
        }
    }

    /** 潮孽按 run.elites 时刻表刷；层末（time ≥ duration）刷潮主，之后不再按时间结束。 */
    private schedule (world: World): void {
        if (world.endless) {
            this.scheduleEndless(world);
            return;
        }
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
                world.events.emit('BossSpawned', { id: b.id, refId: b.refId, name: world.cfg.get<EnemyRow>('enemy', b.refId).name });
            }
        }
    }

    /** 刷一只潮孽（双生潮灵一次刷 2 只）。 */
    private spawnElite (world: World, id: string): void {
        const row = world.cfg.get<EnemyRow>('enemy', id);
        const n = row.spawnCount || 1;
        for (let i = 0; i < n; i++) {
            const e = world.spawnEnemy(id);
            if (!e) continue;
            // 一次刷多只时把同伴错开一点
            if (i > 0) world.push(e, 70, 40);
            world.events.emit('EliteSpawned', { id: e.id, refId: id, name: row.name });
        }
    }

    // ───────── 招式 ─────────

    private cast (world: World, dt: number): void {
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive || e.tier === 'minion') continue;
            if (e.busyT > 0) e.busyT -= dt;
            if (e.invulnT > 0) e.invulnT -= dt;
            const cds = e.moveCds;
            for (let k = 0; k < cds.length; k++) if (cds[k] > 0) cds[k] -= dt;
            // 冻结 / 眩晕 / 前摇 / 冲撞 / 全屏循环中不出招
            if (e.freezeTime > 0 || e.stunTime > 0 || e.busyT > 0 || e.dashLeft > 0 || e.cycleT > 0) continue;
            const row = world.cfg.get<EnemyRow>('enemy', e.refId);
            const moves = row.moves;
            if (!moves) continue;
            for (let k = 0; k < moves.length; k++) {
                const m = moves[k];
                if (m.phase > e.phase || cds[k] > 0) continue;
                cds[k] = m.cd;
                this.castMove(world, e, m, 0);
                break;
            }
        }
    }

    /** 释放一次招式；count > 1 时按 interval 错开连发。 */
    private castMove (world: World, e: Entity, m: EnemyMove, nth: number): void {
        const p = world.player;
        if (!p || !e.alive) return;
        const warn = m.warn === undefined ? 0.6 : m.warn;
        const dmg = m.dmg || 0;
        const ang = Math.atan2(p.y - e.y, p.x - e.x);
        const count = m.count || 1;
        if (nth === 0) {
            e.busyT = Math.max(e.busyT, warn + 0.25);
            playAction(e, 'attack', warn);
        }
        if (nth < count - 1) {
            const next = nth + 1;
            world.after(m.interval === undefined ? 0.5 : m.interval, () => {
                if (e.alive) this.castMove(world, e, m, next);
            });
        }

        switch (m.kind) {
            case 'circle': {
                const tg = makeTelegraph(world.nextFxId(), e, 'circle', warn, dmg);
                tg.r = m.radius || 120;
                tg.follow = true;
                world.telegraphs.push(tg);
                break;
            }
            case 'circleAt': {
                const tg = makeTelegraph(world.nextFxId(), e, 'circle', warn, dmg);
                tg.r = m.radius || 70;
                if (m.at === 'player') {
                    tg.x = p.x;
                    tg.y = p.y;
                } else {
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
                const tg = makeTelegraph(world.nextFxId(), e, 'arc', warn, dmg);
                tg.r = m.radius || 100;
                tg.arc = m.arc || 1;
                tg.ang = ang;
                tg.follow = true;
                world.telegraphs.push(tg);
                break;
            }
            case 'line': {
                const tg = makeTelegraph(world.nextFxId(), e, 'bar', warn, dmg);
                tg.len = m.len || 500;
                tg.width = m.width || 80;
                tg.ang = ang;
                world.telegraphs.push(tg);
                break;
            }
            case 'dash': {
                const tg = makeTelegraph(world.nextFxId(), e, 'bar', warn, dmg);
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
                    if (!e.alive) return;
                    for (let i = 0; i < n; i++) {
                        const s = world.spawnEnemyAt(m.enemy as string, e.x, e.y, 60 + i * 22);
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
                const pool = world.cfg.table<EnemyRow>('enemy').filter((r) => r.tier === 'elite');
                world.after(warn, () => {
                    if (!e.alive || pool.length === 0) return;
                    for (let i = 0; i < n; i++) {
                        const pick = pool[world.rng.int(0, pool.length - 1)];
                        const s = world.spawnEnemy(pick.id);
                        if (s) s.summoned = true;
                    }
                });
                break;
            }
            case 'zone': {
                const tg = makeTelegraph(world.nextFxId(), e, 'circle', warn, 0);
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
                const tg = makeTelegraph(world.nextFxId(), e, 'circle', warn, 0);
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
                const tg = makeTelegraph(world.nextFxId(), e, 'circle', warn, dmg);
                tg.r = m.radius || 110;
                tg.follow = true;
                world.telegraphs.push(tg);
                break;
            }
            case 'submerge':
                e.invulnT = m.dur || 3;
                e.busyT = m.dur || 3;
                setBaseAction(e, 'idle');
                break;
            case 'pull': {
                const tg = makeTelegraph(world.nextFxId(), e, 'circle', warn, dmg);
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
                    if (!pl || !pl.alive) return;
                    pl.curseT = m.dur || 5;
                    pl.curseCdr = m.cdrPct || 0.5;
                    world.events.emit('PlayerCursed', { dur: pl.curseT, cdrPct: pl.curseCdr });
                });
                break;
            case 'rest':
                e.busyT = m.dur || 4;
                setBaseAction(e, 'idle');
                break;
            case 'boneWall':
                this.boneWall(world, e, m, warn, ang);
                break;
            case 'cycle':
                // 全屏循环：进入循环状态，之后由 cycle() 按 interval 步进
                e.cycleT = m.dur || 12;
                e.cycleStep = 0;
                e.cycleNext = 0;
                this.cycleMoves.set(e.id, m);
                world.events.emit('BossCycle', { id: e.id, dur: e.cycleT });
                break;
            case 'tideForce':
            case 'tideField': {
                // 召雾（强制涨潮）/ 掀潮（全场水域）：warn 秒后改潮位（GDD 4.5.4）
                const fullField = m.kind === 'tideField';
                const dur = m.dur || 12;
                world.after(warn, () => {
                    if (!e.alive) return;
                    world.tide.force(world, 'high', dur, fullField);
                });
                break;
            }
            default:
                break;
        }
    }

    /**
     * 骨墙（鲸骨祭司 P1，GDD 7.4）：在祭司与玩家之间生成 n 段骨墙，
     * 挡移动与玩家子弹，持续 life 秒。先白条预警 warn 秒再立墙（危险先可读）。
     */
    private boneWall (world: World, e: Entity, m: EnemyMove, warn: number, ang: number): void {
        const p = world.player;
        if (!p) return;
        const n = m.n || 3;
        const len = m.len || 230;
        const width = m.width || 38;
        const life = m.life || 6;
        const dx = p.x - e.x;
        const dy = p.y - e.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const bx = e.x + (dx / dist) * dist * 0.55;
        const by = e.y + (dy / dist) * dist * 0.55;
        const px = -dy / dist;
        const py = dx / dist;
        const ar = world.arena;
        const placements: { x: number; y: number; ang: number }[] = [];
        for (let i = 0; i < n; i++) {
            const off = i - (n - 1) / 2;
            const x = Math.max(ar.minX + 60, Math.min(ar.maxX - 60, bx + px * off * len * 0.8));
            const y = Math.max(ar.minY + 60, Math.min(ar.maxY - 60, by + py * off * len * 0.8));
            const wang = ang + Math.PI / 2 + off * 0.55;
            placements.push({ x, y, ang: wang });
            const tg = makeTelegraph(world.nextFxId(), e, 'bar', warn, 0);
            tg.x = x - Math.cos(wang) * len / 2;
            tg.y = y - Math.sin(wang) * len / 2;
            tg.ang = wang;
            tg.len = len;
            tg.width = width;
            tg.color = 'white';
            world.telegraphs.push(tg);
        }
        world.after(warn, () => {
            for (let i = 0; i < placements.length; i++) {
                world.walls.push({
                    id: world.nextFxId(),
                    x: placements[i].x,
                    y: placements[i].y,
                    ang: placements[i].ang,
                    len,
                    width,
                    life,
                    maxLife: life,
                });
            }
            // 墙数上限：防止多次释放堆满场（最旧的先塌）
            while (world.walls.length > 9) world.walls.shift();
            world.events.emit('BoneWall', { count: placements.length });
        });
    }

    /**
     * 全屏循环（蚀潮之影 P3，GDD 7.4）：弹幕 → 落羽 → 冲撞循环，间隔 interval 秒，
     * 持续 dur 秒；期间潮主不出其他招式。每段都走正常预警（4.4 硬约束）。
     */
    private cycle (world: World, dt: number): void {
        const p = world.player;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || e.cycleT <= 0) continue;
            if (!e.alive) {
                e.cycleT = 0;
                this.cycleMoves.delete(e.id);
                continue;
            }
            e.cycleT -= dt;
            e.cycleNext -= dt;
            if (e.cycleT <= 0) {
                this.cycleMoves.delete(e.id);
                continue;
            }
            if (e.cycleNext > 0 || !p || !p.alive) continue;
            const m = this.cycleMoves.get(e.id);
            if (!m) continue;
            e.cycleNext = m.interval || 2;
            const warn = m.warn === undefined ? 0.8 : m.warn;
            const dmg = m.cycleDmg || [52, 56, 60];
            const ang = Math.atan2(p.y - e.y, p.x - e.x);
            e.busyT = Math.max(e.busyT, 1.2);
            playAction(e, 'attack', warn);
            if (e.cycleStep === 0) {
                // 弹幕：12 发扇形悬停
                this.volley(world, e, {
                    id: m.id, kind: 'volley', phase: m.phase, cd: m.cd, warn,
                    pattern: 'fan', bullets: 12, spread: 1.6, bulletId: 'bone_arrow',
                    speed: 250, hover: 0.5, dmg: dmg[0],
                }, ang, warn);
            } else if (e.cycleStep === 1) {
                // 落羽：玩家周围 6 处红圈
                for (let k = 0; k < 6; k++) {
                    const tg = makeTelegraph(world.nextFxId(), e, 'circle', warn, dmg[1]);
                    tg.r = 75;
                    const a = world.rng.range(0, Math.PI * 2);
                    const d = world.rng.range(0, 340);
                    const ar = world.arena;
                    tg.x = Math.max(ar.minX + tg.r, Math.min(ar.maxX - tg.r, p.x + Math.cos(a) * d));
                    tg.y = Math.max(ar.minY + tg.r, Math.min(ar.maxY - tg.r, p.y + Math.sin(a) * d));
                    world.telegraphs.push(tg);
                }
            } else {
                // 冲撞：长条预警后冲锋
                const tg = makeTelegraph(world.nextFxId(), e, 'bar', warn, dmg[2]);
                tg.len = 600;
                tg.width = 110;
                tg.ang = ang;
                tg.dash = true;
                tg.dashSpeed = 720;
                tg.dashStun = 1.5;
                world.telegraphs.push(tg);
            }
            e.cycleStep = (e.cycleStep + 1) % 3;
        }
    }

    /** 弹幕：ring 环形 / fan 扇形 / aimed 瞄准连发；hover 秒悬停后飞出。 */
    private volley (world: World, e: Entity, m: EnemyMove, ang: number, warn: number): void {
        const n = m.bullets || 6;
        const speed = m.bulletSpeed || 240;
        const hover = m.hover || 0;
        const pattern = m.pattern || 'ring';
        const spread = m.spreadAngle !== undefined ? m.spreadAngle : (m.spread || 0.6);
        world.after(warn, () => {
            if (!e.alive) return;
            for (let i = 0; i < n; i++) {
                let a = ang;
                if (pattern === 'ring') a = (i / n) * Math.PI * 2;
                else if (n > 1) a = ang - spread / 2 + (spread * i) / (n - 1);
                const b = world.spawnBullet(m.bulletId as string, e, a, 1);
                b.atk = m.dmg || e.atk;
                b.mult = 1;
                if (hover > 0) {
                    b.vx = 0;
                    b.vy = 0;
                    const vx = Math.cos(a) * speed;
                    const vy = Math.sin(a) * speed;
                    world.after(hover, () => {
                        if (!b.alive) return;
                        b.vx = vx;
                        b.vy = vy;
                    });
                }
            }
        });
    }

    /** 分裂：克隆体与本体共享血量（world.hpGroups）。 */
    private split (world: World, e: Entity, m: EnemyMove, warn: number): void {
        const clones = m.clones || 2;
        world.after(warn, () => {
            if (!e.alive) return;
            const gid = world.nextHpGroup();
            const group = { hp: e.hp, maxHp: e.maxHp, members: [e] };
            world.hpGroups.set(gid, group);
            e.hpGroup = gid;
            for (let i = 0; i < clones; i++) {
                const c = world.spawnEnemyAt(e.refId, e.x, e.y, 0);
                if (!c) continue;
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

    private dash (world: World, dt: number): void {
        const p = world.player;
        const list = world.entities;
        const ar = world.arena;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive || e.dashLeft <= 0) continue;
            if (e.freezeTime > 0 || e.stunTime > 0) {
                e.dashLeft = 0;
                continue;
            }
            const sp = Math.sqrt(e.dashVx * e.dashVx + e.dashVy * e.dashVy);
            const stepLen = sp * dt;
            const nx = e.x + e.dashVx * dt;
            const ny = e.y + e.dashVy * dt;
            const hitArena = nx < ar.minX + e.radius || nx > ar.maxX - e.radius || ny < ar.minY + e.radius || ny > ar.maxY - e.radius;
            // 骨墙同样能拦冲撞（大世界里场地边缘太远，骨墙成为撞墙眩晕的触发物）
            const hitBone = world.walls.length > 0 && world.pointInWall(nx, ny, e.radius * 0.6);
            const hitWall = hitArena || hitBone;
            if (!hitBone) {
                e.x = Math.max(ar.minX + e.radius, Math.min(ar.maxX - e.radius, nx));
                e.y = Math.max(ar.minY + e.radius, Math.min(ar.maxY - e.radius, ny));
            }
            e.dashLeft -= stepLen;
            setBaseAction(e, 'move');

            if (p && p.alive && !e.dashHit) {
                const dx = p.x - e.x;
                const dy = p.y - e.y;
                const touch = e.radius + p.radius;
                if (dx * dx + dy * dy <= touch * touch) {
                    e.dashHit = true;
                    world.damage.resolve(world, null, e, p, e.dashDmg, e.dashVx, e.dashVy, 'dash');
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

    private phase (world: World): void {
        const b = world.boss;
        if (!b || !b.alive) return;
        const ratio = b.hp / b.maxHp;
        let target = 0;
        for (let i = 0; i < PHASE_AT.length; i++) if (ratio <= PHASE_AT[i]) target = i + 1;
        if (target <= b.phase) return;
        b.phase = target;
        b.invulnT = 1;
        playAction(b, 'phase', 1);
        // 切阶段：清敌方弹幕 + 掉一条治疗鱼（GDD 7.4）
        world.clearHostileBullets();
        world.dropPickup('heal_fish', b.x, b.y);
        for (let i = 0; i < b.moveCds.length; i++) b.moveCds[i] = Math.min(b.moveCds[i], 1.2);
        world.events.emit('BossPhase', { id: b.id, phase: target, x: b.x, y: b.y });
    }

    private hpLoss (world: World): void {
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive || e.tier !== 'boss') continue;
            const row = world.cfg.get<EnemyRow>('enemy', e.refId);
            const cfg = row.hpLossSummon;
            if (!cfg) continue;
            const lost = 1 - e.hp / e.maxHp;
            const should = Math.floor(lost / cfg.everyPct);
            if (should <= e.hpLossCount) continue;
            e.hpLossCount = should;
            for (let k = 0; k < cfg.n; k++) world.spawnEnemyAt(cfg.enemy, e.x, e.y, 80);
        }
    }
}
