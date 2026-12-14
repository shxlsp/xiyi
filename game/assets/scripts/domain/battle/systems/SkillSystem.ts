// 技能系统（工作流 B10）：把 skill 表里的 16 种主动行为落成领域逻辑。
//
// 结构：
//   · 冷却型技能（shoot / bounce / beam / zoneFeet / zoneFall / vortex / strike / freeze /
//     summonDash / tide / dash / echo）—— 冷却好了触发一次 fire()，没目标就不进冷却
//   · 常驻型技能（orbit / summonFollow）—— 每步更新位置与命中
//   · 击杀触发（zoneKill）—— 由 world.onKill 调 skills.onKill
//   · 区域（world.zones）与召唤物（world.summons）由本系统推进
//   · 表现层只读 world.fxFrame（每步重建）与 world.fxOnce（一次性，带 life）
//
// 领域层零 cc 依赖：所有表现都通过 SkillFx 描述，由 view/SkillFxLayer 画。
import type { PlayerRow, SkillParams, SkillRow } from '../../../data/tables';
import type { Entity } from '../Entity';
import { paramsOf } from '../Skills';
import type { SkillInstance } from '../Skills';
import type { System } from '../System';
import type { World } from '../World';

/** 环绕物命中半径（px） */
const ORBIT_HIT_R = 26;
/** 区域跳伤间隔（秒） */
const ZONE_TICK = 0.5;
/** 召唤物冲刺速度（px/s） */
const CROW_SPEED = 460;
/** 潮灵绕玩家的半径与索敌范围 */
const LING_ORBIT_R = 58;
const LING_RANGE = 230;
/** 鸦群索敌范围 */
const CROW_RANGE = 560;
/** 技能索敌范围（弹道 / 光束 / 雷击） */
const AIM_RANGE = 620;
/** 区域跳伤 / 爆炸的最大作用距离（防止全屏误伤） */
const ZONE_MAX_R = 420;

export interface Zone {
    id: number;
    kind: 'pool' | 'cloud' | 'vortex' | 'field' | 'fall' | 'trail';
    skin: string;
    x: number;
    y: number;
    radius: number;
    life: number;
    maxLife: number;
    /** 每 ZONE_TICK 跳一次伤害的倍率（×ATK），0 = 不跳伤 */
    dps: number;
    tick: number;
    slowPct: number;
    slowTime: number;
    follow: boolean;
    /** 牵引速度（px/s），0 = 不牵引 */
    pull: number;
    /** 坠羽：落地前预警剩余；>0 时只画预警圈 */
    delay: number;
    /** 坠羽落地 / 涡渊爆炸的伤害倍率（×ATK） */
    dmg: number;
    stun: number;
    /** 毒藻云：扩散时间点与倍率 */
    expandAt: number;
    expandMult: number;
    expanded: boolean;
    erosionDps: number;
    erosionTime: number;
    /** 涡渊觉醒：爆炸后留下的引力场时间与每秒倍率 */
    fieldTime: number;
    fieldDps: number;
    skillId: string;
}

export interface Summon {
    id: number;
    kind: 'ling' | 'crow';
    skin: string;
    x: number;
    y: number;
    px: number;
    py: number;
    angle: number;
    life: number;
    interval: number;
    cd: number;
    dmg: number;
    crit: boolean;
    targetId: number;
    skillId: string;
    /** 冲刺命中后还能存在多久（秒）；0 = 撞完即消失 */
    persist: number;
    /** 鸦灵命中冷却剩余（秒）：持续型鸦灵按 interval 节奏打，不逐帧结算 */
    hitCd: number;
}

export interface SkillFx {
    id: number;
    kind: 'orbit' | 'zone' | 'summon' | 'telegraph' | 'strike' | 'beam' | 'burst' | 'ring';
    skin: string;
    x: number;
    y: number;
    radius: number;
    angle: number;
    length: number;
    life: number;
    maxLife: number;
}

/** 复用数组，避免每步分配 */
const hits: Entity[] = [];
const ranked: Entity[] = [];

export class SkillSystem implements System {
    readonly name = 'skill';

    update (world: World, dt: number): void {
        const p = world.player;
        // fxFrame 由 World.step 开头统一清空（TraitSystem 等先行系统也要往里塞）
        this.expireOnce(world, dt);
        if (!p || !p.alive) return;
        // 敌人刚被 AI 推过位置，查询前重建一次索引
        world.spatial.rebuild(world);

        const skills = world.skills;
        for (let i = 0; i < skills.actives.length; i++) {
            const inst = skills.actives[i];
            const row = world.cfg.get<SkillRow>('skill', inst.id);
            const prm = paramsOf(row, inst);
            this.tick(world, p, inst, row, prm, dt);
        }
        this.zones(world, p, dt);
        this.summons(world, p, dt);
    }

    /** 一次性特效到期移除。 */
    private expireOnce (world: World, dt: number): void {
        const list = world.fxOnce;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const f = list[i];
            f.life -= dt;
            if (f.life > 0) list[w++] = f;
        }
        list.length = w;
    }

    // ───────── 技能主循环 ─────────

    private tick (world: World, p: Entity, inst: SkillInstance, row: SkillRow, prm: SkillParams, dt: number): void {
        const b = row.behavior;
        if (b === 'orbit') {
            this.orbit(world, p, inst, row, prm, dt);
            return;
        }
        if (b === 'summonFollow') {
            this.syncLing(world, p, inst, row, prm);
            return;
        }
        if (b === 'zoneKill') return; // 击杀触发，见 World.onKill

        if (inst.cd > 0) {
            inst.cd -= dt;
            return;
        }
        if (!this.fire(world, p, inst, row, prm, 1, false)) return; // 没目标 / 没条件：保持就绪
        // 蚀羽领域：诅咒期间技能冷却 +curseCdr
        const cdr = p.cdrPct - (p.curseT > 0 ? p.curseCdr : 0);
        const tideCd = b === 'tide' ? world.tide.surgeCdMult() : 1;
        inst.cd = Math.max(0.2, (prm.cd || 1) * (1 - cdr) * tideCd);
        if (b !== 'echo') world.skills.lastCast = { id: inst.id, level: inst.level, awake: inst.awake };
    }

    /** 触发一次技能。返回 false = 这次没放出来（不进冷却）。 */
    private fire (world: World, p: Entity, inst: SkillInstance, row: SkillRow, prm: SkillParams, power: number, echo: boolean): boolean {
        switch (row.behavior) {
            case 'shoot': return this.fireShoot(world, p, row, prm, power);
            case 'bounce': return this.fireBounce(world, p, row, prm, power);
            case 'beam': return this.fireBeam(world, p, row, prm, power);
            case 'zoneFeet': return this.firePool(world, p, row, prm, power);
            case 'zoneFall': return this.fireFall(world, p, row, prm, power);
            case 'vortex': return this.fireVortex(world, p, row, prm, power);
            case 'strike': return this.fireStrike(world, p, row, prm, power);
            case 'freeze': return this.fireFreeze(world, p, row, prm);
            case 'summonDash': return this.fireCrows(world, p, row, prm, power);
            case 'tide': return this.fireTide(world, p, row, prm, power);
            case 'dash': return this.fireDash(world, p, row, prm, power);
            case 'echo': return this.fireEcho(world, p, inst, row, prm, echo);
            default: return false; // orbit / summonFollow / zoneKill 不走 fire
        }
    }

    // ───────── 环绕 ─────────

    private orbit (world: World, p: Entity, inst: SkillInstance, row: SkillRow, prm: SkillParams, dt: number): void {
        const count = prm.count || 1;
        const radius = (prm.radius || 90) * (1 + p.radiusPct);
        inst.angle += ((prm.degPerSec || 180) * Math.PI / 180) * dt;
        if (inst.angle > Math.PI * 2) inst.angle -= Math.PI * 2;

        // 命中冷却递减
        const hc = inst.hitCd;
        let w = 0;
        for (let i = 0; i < hc.length; i++) {
            hc[i].t -= dt;
            if (hc[i].t > 0) hc[w++] = hc[i];
        }
        hc.length = w;

        for (let i = 0; i < count; i++) {
            const a = inst.angle + (i * Math.PI * 2) / count;
            const x = p.x + Math.cos(a) * radius;
            const y = p.y + Math.sin(a) * radius;
            world.spatial.queryCircle(x, y, ORBIT_HIT_R, hits);
            for (let h = 0; h < hits.length; h++) {
                const e = hits[h];
                if (!e.alive) continue;
                if (this.cooling(inst, e.id)) continue;
                inst.hitCd.push({ id: e.id, t: prm.hitCd || 0.5 });
                world.stats.hits++;
                world.damage.resolve(world, p, p, e, p.atk * (prm.dmg || 1), e.x - p.x, e.y - p.y, row.id);
                if (prm.slowPct) world.status.slow(e, prm.slowPct, prm.slowTime || 1);
                if (prm.bleedChance && world.rng.chance(prm.bleedChance)) {
                    world.status.dot(e, (prm.bleedDps || 0) * p.atk, prm.bleedTime || 3, 1);
                }
                if (prm.erosionDps) {
                    world.status.dot(e, prm.erosionDps * p.atk, prm.erosionTime || 3, prm.erosionMax || 5);
                }
            }
            world.fxFrame.push({
                id: inst.fxBase * 16 + i,
                kind: 'orbit',
                skin: row.fx || row.icon,
                x, y,
                radius: ORBIT_HIT_R,
                angle: a,
                length: 0,
                life: 0,
                maxLife: 0,
            });
        }
    }

    private cooling (inst: SkillInstance, id: number): boolean {
        for (let i = 0; i < inst.hitCd.length; i++) if (inst.hitCd[i].id === id) return true;
        return false;
    }

    // ───────── 弹道 ─────────

    private fireShoot (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        const t = world.spatial.nearest(p.x, p.y, AIM_RANGE);
        if (!t) return false;
        const b = world.spawnBullet(prm.bulletId || 'feather_dart', p, Math.atan2(t.y - p.y, t.x - p.x), (prm.dmg || 1) * power);
        b.splitCount = prm.splitCount || 0;
        b.splitMult = prm.splitMult || 0;
        b.splitPierce = prm.splitPierce || 0;
        b.splitCrit = !!prm.splitCrit;
        this.burst(world, row.fx || row.icon, p.x, p.y, 36, 0.25);
        return true;
    }

    private fireBounce (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        const t = world.spatial.nearest(p.x, p.y, AIM_RANGE);
        if (!t) return false;
        const b = world.spawnBullet(prm.bulletId || 'tide_orb', p, Math.atan2(t.y - p.y, t.x - p.x), (prm.dmg || 1) * power);
        b.bounceLeft = prm.bounces || 0;
        b.bounceDecay = prm.decay || 0;
        this.burst(world, row.fx || row.icon, p.x, p.y, 40, 0.25);
        return true;
    }

    // ───────── 光束 ─────────

    private fireBeam (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        const t = world.spatial.nearest(p.x, p.y, AIM_RANGE);
        if (!t) return false;
        const base = Math.atan2(t.y - p.y, t.x - p.x);
        const beams = prm.beams || 1;
        const spread = ((prm.spreadDeg || 0) * Math.PI) / 180;
        const length = prm.length || 600;
        const halfW = (prm.width || 40) / 2;
        let any = false;

        for (let i = 0; i < beams; i++) {
            const a = beams > 1 ? base + (i - (beams - 1) / 2) * spread : base;
            const cx = Math.cos(a);
            const cy = Math.sin(a);
            world.spatial.queryCircle(p.x + cx * length / 2, p.y + cy * length / 2, length / 2 + halfW, hits);
            for (let h = 0; h < hits.length; h++) {
                const e = hits[h];
                if (!e.alive) continue;
                const dx = e.x - p.x;
                const dy = e.y - p.y;
                const along = dx * cx + dy * cy;
                if (along < 0 || along > length) continue;
                const side = Math.abs(-dx * cy + dy * cx);
                if (side > halfW + e.radius) continue;
                world.stats.hits++;
                world.damage.resolve(world, p, p, e, p.atk * (prm.dmg || 1) * power, cx, cy, row.id);
                any = true;
            }
            world.fxOnce.push({
                id: world.nextFxId(),
                kind: 'beam',
                skin: row.fx || row.icon,
                x: p.x,
                y: p.y,
                radius: halfW,
                angle: a,
                length,
                life: 0.32,
                maxLife: 0.32,
            });
        }
        void any;
        return true;
    }

    // ───────── 区域 ─────────

    private firePool (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        // 潮池：退潮范围 −20% / 涨潮 +20% 且额外 +50%（GDD 4.5.2 / 4.5.4）
        const radius = (prm.radius || 110) * (1 + p.radiusPct) * world.tide.poolRangeMult();
        world.zones.push({
            id: world.nextFxId(),
            kind: 'pool',
            skin: row.fx || row.icon,
            x: p.x,
            y: p.y,
            radius,
            life: prm.duration || 5,
            maxLife: prm.duration || 5,
            dps: (prm.dps || 0) * power * world.tide.tideSkillDmgMult(),
            tick: 0,
            slowPct: prm.slowPct || 0,
            slowTime: 1,
            follow: !!prm.follow,
            pull: 0,
            delay: 0,
            dmg: 0,
            stun: 0,
            expandAt: 0,
            expandMult: 1,
            expanded: false,
            erosionDps: 0,
            erosionTime: 0,
            fieldTime: 0,
            fieldDps: 0,
            skillId: row.id,
        });
        return true;
    }

    private fireFall (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        if (world.spatial.count() === 0) return false;
        const count = prm.count || 1;
        const radius = (prm.radius || 100) * (1 + p.radiusPct);
        for (let i = 0; i < count; i++) {
            const t = this.randomEnemy(world, 520);
            const x = t ? t.x : p.x + world.rng.range(-160, 160);
            const y = t ? t.y : p.y + world.rng.range(-160, 160);
            world.zones.push({
                id: world.nextFxId(),
                kind: 'fall',
                skin: row.fx || row.icon,
                x, y,
                radius,
                life: prm.delay || 0.8,
                maxLife: prm.delay || 0.8,
                dps: 0,
                tick: 0,
                slowPct: 0,
                slowTime: 0,
                follow: false,
                pull: 0,
                delay: prm.delay || 0.8,
                dmg: (prm.dmg || 1) * power,
                stun: prm.stun || 0,
                expandAt: 0,
                expandMult: 1,
                expanded: false,
                erosionDps: 0,
                erosionTime: 0,
                fieldTime: 0,
                fieldDps: 0,
                skillId: row.id,
            });
        }
        return true;
    }

    private fireVortex (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        const t = this.farthestEnemy(world, p, 640);
        if (!t) return false;
        const radius = (prm.radius || 160) * (1 + p.radiusPct);
        world.zones.push({
            id: world.nextFxId(),
            kind: 'vortex',
            skin: row.fx || row.icon,
            x: t.x,
            y: t.y,
            radius,
            life: prm.pullTime || 2,
            maxLife: prm.pullTime || 2,
            dps: 0,
            tick: 0,
            slowPct: 0,
            slowTime: 0,
            follow: false,
            pull: (prm.pull || 1) * 130,
            delay: 0,
            dmg: (prm.dmg || 1) * power,
            stun: 0,
            expandAt: 0,
            expandMult: 1,
            expanded: false,
            erosionDps: 0,
            erosionTime: 0,
            fieldTime: prm.fieldTime || 0,
            fieldDps: prm.fieldDps || 0,
            skillId: row.id,
        });
        return true;
    }

    /** 毒藻云：击杀时在尸体处留下毒云（World.onKill → skills.onKill → 这里）。 */
    spawnCloud (world: World, p: Entity, row: SkillRow, prm: SkillParams, x: number, y: number): void {
        world.zones.push({
            id: world.nextFxId(),
            kind: 'cloud',
            skin: row.fx || row.icon,
            x, y,
            radius: (prm.radius || 70) * (1 + p.radiusPct),
            life: prm.duration || 3,
            maxLife: prm.duration || 3,
            dps: prm.dps || 0,
            tick: 0,
            slowPct: 0,
            slowTime: 0,
            follow: false,
            pull: 0,
            delay: 0,
            dmg: 0,
            stun: 0,
            expandAt: prm.expandAt || 0,
            expandMult: prm.expandMult || 1,
            expanded: false,
            erosionDps: prm.erosionDps || 0,
            erosionTime: prm.erosionTime || 0,
            fieldTime: 0,
            fieldDps: 0,
            skillId: row.id,
        });
    }

    // ───────── 天降 / 控制 ─────────

    private fireStrike (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        ranked.length = 0;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive) continue;
            const dx = e.x - p.x;
            const dy = e.y - p.y;
            if (dx * dx + dy * dy > AIM_RANGE * AIM_RANGE) continue;
            ranked.push(e);
        }
        if (ranked.length === 0) return false;
        ranked.sort((a, b) => b.hp - a.hp);
        const count = Math.min(prm.count || 1, ranked.length);
        const dmg = p.atk * (prm.dmg || 1) * power;
        const split = prm.split || 0;

        for (let i = 0; i < count; i++) {
            const e = ranked[i];
            const ex = e.x;
            const ey = e.y;
            world.stats.hits++;
            const wetMult = world.tide.thunderWetMult(e) * world.tide.tideSkillDmgMult();
            world.damage.resolve(world, p, p, e, dmg * wetMult, ex - p.x, ey - p.y, row.id);
            this.burst(world, row.fx || row.icon, ex, ey, 56, 0.3);
            world.fxOnce.push({
                id: world.nextFxId(), kind: 'strike', skin: row.fx || row.icon,
                x: ex, y: ey, radius: 56, angle: 0, length: 0, life: 0.3, maxLife: 0.3,
            });
            // 雷潮：每道雷分裂出小雷
            for (let s = 0; s < split; s++) {
                const t = this.randomEnemy(world, 240, e);
                if (!t) break;
                world.stats.hits++;
                world.damage.resolve(world, p, p, t, dmg * (prm.splitMult || 0.5), t.x - p.x, t.y - p.y, row.id);
                this.burst(world, row.fx || row.icon, t.x, t.y, 36, 0.25);
            }
        }
        return true;
    }

    private fireFreeze (world: World, p: Entity, row: SkillRow, prm: SkillParams): boolean {
        const radius = (prm.radius || 150) * (1 + p.radiusPct);
        world.spatial.queryCircle(p.x, p.y, radius, hits);
        if (hits.length === 0) return false;
        const trait = world.cfg.get<PlayerRow>('player', p.refId).trait;
        for (let i = 0; i < hits.length; i++) {
            const e = hits[i];
            if (!e.alive) continue;
            // 衔霜【凝霜】：冻结水中敌人时长 +50%（GDD 4.5.4）
            const wetBonus = trait && trait.freezeWetPct && world.tide.isWet(e)
                ? 1 + trait.freezeWetPct : 1;
            world.status.freeze(e, (prm.freeze || 1.5) * wetBonus, prm.vulnPct || 0);
        }
        world.fxOnce.push({
            id: world.nextFxId(), kind: 'ring', skin: row.fx || row.icon,
            x: p.x, y: p.y, radius, angle: 0, length: 0, life: 0.5, maxLife: 0.5,
        });
        return true;
    }

    // ───────── 召唤 ─────────

    private fireCrows (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        if (world.spatial.count() === 0) return false;
        const count = prm.count || 1;
        for (let i = 0; i < count; i++) {
            const a = (i / count) * Math.PI * 2;
            world.summons.push({
                id: world.nextFxId(),
                kind: 'crow',
                skin: row.fx || row.icon,
                x: p.x + Math.cos(a) * 40,
                y: p.y + Math.sin(a) * 40,
                px: p.x,
                py: p.y,
                angle: a,
                life: prm.persist && prm.persist > 0 ? prm.persist : 6,
                interval: prm.interval || 1,
                cd: 0,
                dmg: (prm.dmg || 1) * power,
                crit: false,
                targetId: 0,
                skillId: row.id,
                persist: prm.persist || 0,
                hitCd: 0,
            });
        }
        this.burst(world, row.fx || row.icon, p.x, p.y, 44, 0.25);
        return true;
    }

    /** 潮灵：数量跟着等级走，多了删、少了补。 */
    private syncLing (world: World, p: Entity, inst: SkillInstance, row: SkillRow, prm: SkillParams): void {
        const want = prm.count || 1;
        let have = 0;
        const list = world.summons;
        for (let i = 0; i < list.length; i++) if (list[i].skillId === row.id && list[i].kind === 'ling') have++;
        for (let i = have; i < want; i++) {
            list.push({
                id: world.nextFxId(),
                kind: 'ling',
                skin: row.fx || row.icon,
                x: p.x,
                y: p.y,
                px: p.x,
                py: p.y,
                angle: (i / want) * Math.PI * 2,
                life: 1e9,
                interval: prm.interval || 1,
                cd: 0.4,
                dmg: prm.dmg || 1,
                crit: !!prm.crit,
                targetId: 0,
                skillId: row.id,
                persist: 0,
                hitCd: 0,
            });
        }
        if (have > want) {
            let kill = have - want;
            for (let i = list.length - 1; i >= 0 && kill > 0; i--) {
                if (list[i].skillId === row.id && list[i].kind === 'ling') {
                    list.splice(i, 1);
                    kill--;
                }
            }
        }
        // 每次升级 / 觉醒后把参数同步给已存在的潮灵
        for (let i = 0; i < list.length; i++) {
            const s = list[i];
            if (s.skillId !== row.id || s.kind !== 'ling') continue;
            s.dmg = prm.dmg || 1;
            s.interval = prm.interval || 1;
            s.crit = !!prm.crit;
        }
    }

    // ───────── 潮涌 / 冲刺 / 回声 ─────────

    private fireTide (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        const list = world.entities;
        let any = false;
        const dmg = p.atk * (prm.dmg || 1) * power * world.tide.tideSkillDmgMult();
        const knock = prm.knock || 0;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive) continue;
            any = true;
            const dx = e.x - p.x;
            const dy = e.y - p.y;
            const d = Math.sqrt(dx * dx + dy * dy) || 1;
            world.stats.hits++;
            world.damage.resolve(world, p, p, e, dmg, dx, dy, row.id);
            if (e.alive && knock > 0) world.push(e, (dx / d) * knock, (dy / d) * knock);
            if (e.alive && prm.slowPct) world.status.slow(e, prm.slowPct, prm.slowTime || 2);
        }
        world.fxOnce.push({
            id: world.nextFxId(), kind: 'ring', skin: row.fx || row.icon,
            x: p.x, y: p.y, radius: 520, angle: 0, length: 0, life: 0.6, maxLife: 0.6,
        });
        // 大潮：1.5s 后二次回卷，把敌人拉回来再打一次
        if (any && prm.second) {
            const secondDmg = p.atk * (prm.secondDmg || 1) * power;
            world.after(1.5, () => {
                const l2 = world.entities;
                for (let i = 0; i < l2.length; i++) {
                    const e = l2[i];
                    if (e.kind !== 'enemy' || !e.alive) continue;
                    const dx = p.x - e.x;
                    const dy = p.y - e.y;
                    const d = Math.sqrt(dx * dx + dy * dy) || 1;
                    world.stats.hits++;
                    world.damage.resolve(world, p, p, e, secondDmg, -dx, -dy, row.id);
                    if (e.alive) world.push(e, (dx / d) * Math.min(180, d * 0.6), (dy / d) * Math.min(180, d * 0.6));
                }
                world.fxOnce.push({
                    id: world.nextFxId(), kind: 'ring', skin: row.fx || row.icon,
                    x: p.x, y: p.y, radius: 380, angle: 0, length: 0, life: 0.6, maxLife: 0.6,
                });
            });
        }
        return any;
    }

    private fireDash (world: World, p: Entity, row: SkillRow, prm: SkillParams, power: number): boolean {
        const mx = world.input.moveX;
        const my = world.input.moveY;
        const len = Math.sqrt(mx * mx + my * my);
        if (len < 0.1) return false; // 站着不动不冲刺，保持就绪
        const nx = mx / len;
        const ny = my / len;
        const times = prm.times || 1;
        const dist = prm.distance || 160;
        const dmg = p.atk * (prm.dmg || 1) * power;

        for (let n = 0; n < times; n++) {
            const sx = p.x;
            const sy = p.y;
            world.push(p, nx * dist, ny * dist);
            // 路径上的敌人
            world.spatial.queryCircle((sx + p.x) / 2, (sy + p.y) / 2, dist / 2 + 40, hits);
            for (let i = 0; i < hits.length; i++) {
                const e = hits[i];
                if (!e.alive) continue;
                // 只打离路径线段近的
                const along = (e.x - sx) * nx + (e.y - sy) * ny;
                if (along < -20 || along > dist + 20) continue;
                const side = Math.abs(-(e.x - sx) * ny + (e.y - sy) * nx);
                if (side > 44 + e.radius) continue;
                world.stats.hits++;
                world.damage.resolve(world, p, p, e, dmg, nx, ny, row.id);
                if (e.alive && prm.slowPct) world.status.slow(e, prm.slowPct, prm.slowTime || 2);
            }
            // 风痕
            world.zones.push({
                id: world.nextFxId(),
                kind: 'trail',
                skin: row.fx || row.icon,
                x: (sx + p.x) / 2,
                y: (sy + p.y) / 2,
                radius: 60,
                life: 1.2,
                maxLife: 1.2,
                dps: 0,
                tick: 0,
                slowPct: prm.slowPct || 0,
                slowTime: prm.slowTime || 2,
                follow: false,
                pull: 0,
                delay: 0,
                dmg: 0,
                stun: 0,
                expandAt: 0,
                expandMult: 1,
                expanded: false,
                erosionDps: 0,
                erosionTime: 0,
                fieldTime: 0,
                fieldDps: 0,
                skillId: row.id,
            });
            world.fxOnce.push({
                id: world.nextFxId(), kind: 'beam', skin: row.fx || row.icon,
                x: sx, y: sy, radius: 22, angle: Math.atan2(ny, nx), length: dist, life: 0.3, maxLife: 0.3,
            });
        }
        return true;
    }

    private fireEcho (world: World, p: Entity, inst: SkillInstance, row: SkillRow, prm: SkillParams, echo: boolean): boolean {
        const last = world.skills.lastCast;
        if (!last || last.id === 'huishengchao') return false;
        const src = world.skills.find(last.id);
        if (!src) return false;
        const srcRow = world.cfg.get<SkillRow>('skill', last.id);
        const prm2 = paramsOf(srcRow, src);
        const times = prm.times || 1;
        for (let i = 0; i < times; i++) this.fire(world, p, src, srcRow, prm2, prm.power || 1, true);
        // 回声潮自己的特效（row 是回声潮这一行）
        this.burst(world, row.fx || row.icon, p.x, p.y, 48, 0.3);
        return true;
    }

    // ───────── 区域推进 ─────────

    private zones (world: World, p: Entity, dt: number): void {
        const list = world.zones;
        // 区域跳伤可能击杀敌人 → 触发毒藻云往 list 里追加新区域，先记下原长度
        const n = list.length;
        let w = 0;
        for (let i = 0; i < n; i++) {
            const z = list[i];

            // 坠羽：先画预警圈，到点落地结算
            if (z.kind === 'fall') {
                z.delay -= dt;
                z.life -= dt;
                world.fxFrame.push({
                    id: z.id, kind: 'telegraph', skin: z.skin,
                    x: z.x, y: z.y, radius: z.radius, angle: 0, length: 0,
                    life: z.delay, maxLife: z.maxLife,
                });
                if (z.delay > 0) {
                    list[w++] = z;
                    continue;
                }
                this.impact(world, p, z);
                continue;
            }

            z.life -= dt;
            if (z.life <= 0) {
                if (z.kind === 'vortex') this.explode(world, p, z);
                continue;
            }
            if (z.follow) {
                z.x = p.x;
                z.y = p.y;
            }
            if (z.expandAt > 0 && !z.expanded && z.maxLife - z.life >= z.expandAt) {
                z.expanded = true;
                z.radius *= z.expandMult;
            }
            if (z.pull > 0) this.pull(world, z, dt);
            if (z.dps > 0 || z.slowPct > 0 || z.erosionDps > 0) {
                z.tick += dt;
                if (z.tick >= ZONE_TICK) {
                    z.tick -= ZONE_TICK;
                    this.zoneTick(world, p, z);
                }
            }
            world.fxFrame.push({
                id: z.id, kind: 'zone', skin: z.skin,
                x: z.x, y: z.y, radius: z.radius, angle: 0, length: 0,
                life: z.life, maxLife: z.maxLife,
            });
            list[w++] = z;
        }
        // 循环中新生成的区域（击杀触发）补到后面
        for (let i = n; i < list.length; i++) list[w++] = list[i];
        list.length = w;
    }

    private zoneTick (world: World, p: Entity, z: Zone): void {
        world.spatial.queryCircle(z.x, z.y, z.radius, hits);
        for (let i = 0; i < hits.length; i++) {
            const e = hits[i];
            if (!e.alive) continue;
            if (z.dps > 0) {
                world.stats.hits++;
                world.damage.resolve(world, p, p, e, p.atk * z.dps * ZONE_TICK, e.x - z.x, e.y - z.y, z.skillId);
            }
            if (!e.alive) continue;
            if (z.slowPct > 0) world.status.slow(e, z.slowPct, z.slowTime || 1);
            if (z.erosionDps > 0) world.status.dot(e, z.erosionDps * p.atk, z.erosionTime || 3, 5);
        }
    }

    private pull (world: World, z: Zone, dt: number): void {
        world.spatial.queryCircle(z.x, z.y, z.radius, hits);
        for (let i = 0; i < hits.length; i++) {
            const e = hits[i];
            if (!e.alive) continue;
            const dx = z.x - e.x;
            const dy = z.y - e.y;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < 6) continue;
            const step = Math.min(d, z.pull * dt);
            e.x += (dx / d) * step;
            e.y += (dy / d) * step;
        }
    }

    /** 坠羽落地：范围伤害 + 眩晕。 */
    private impact (world: World, p: Entity, z: Zone): void {
        world.spatial.queryCircle(z.x, z.y, z.radius, hits);
        for (let i = 0; i < hits.length; i++) {
            const e = hits[i];
            if (!e.alive) continue;
            world.stats.hits++;
            world.damage.resolve(world, p, p, e, p.atk * z.dmg, e.x - z.x, e.y - z.y, z.skillId);
            if (e.alive && z.stun > 0) world.status.stun(e, z.stun);
        }
        this.burst(world, z.skin, z.x, z.y, z.radius, 0.35);
    }

    /** 涡渊牵引结束：爆炸；觉醒「归墟之眼」时留下引力场。 */
    private explode (world: World, p: Entity, z: Zone): void {
        world.spatial.queryCircle(z.x, z.y, z.radius, hits);
        for (let i = 0; i < hits.length; i++) {
            const e = hits[i];
            if (!e.alive) continue;
            world.stats.hits++;
            world.damage.resolve(world, p, p, e, p.atk * z.dmg, e.x - z.x, e.y - z.y, z.skillId);
        }
        this.burst(world, z.skin, z.x, z.y, z.radius, 0.4);
        if (z.fieldTime > 0) {
            world.zones.push({
                id: world.nextFxId(),
                kind: 'field',
                skin: z.skin,
                x: z.x,
                y: z.y,
                radius: z.radius,
                life: z.fieldTime,
                maxLife: z.fieldTime,
                dps: z.fieldDps,
                tick: 0,
                slowPct: 0,
                slowTime: 0,
                follow: false,
                pull: 90,
                delay: 0,
                dmg: 0,
                stun: 0,
                expandAt: 0,
                expandMult: 1,
                expanded: false,
                erosionDps: 0,
                erosionTime: 0,
                fieldTime: 0,
                fieldDps: 0,
                skillId: z.skillId,
            });
        }
    }

    // ───────── 召唤物推进 ─────────

    private summons (world: World, p: Entity, dt: number): void {
        const list = world.summons;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const s = list[i];
            s.px = s.x;
            s.py = s.y;
            if (s.kind === 'ling') {
                this.ling(world, p, s, dt);
                list[w++] = s;
            } else {
                if (this.crow(world, p, s, dt)) list[w++] = s;
            }
            world.fxFrame.push({
                id: s.id, kind: 'summon', skin: s.skin,
                x: s.x, y: s.y, radius: s.kind === 'ling' ? 22 : 18, angle: s.angle, length: 0,
                life: 0, maxLife: 0,
            });
        }
        list.length = w;
    }

    private ling (world: World, p: Entity, s: Summon, dt: number): void {
        s.angle += dt * 1.6;
        const tx = p.x + Math.cos(s.angle) * LING_ORBIT_R;
        const ty = p.y + Math.sin(s.angle) * LING_ORBIT_R;
        s.x += (tx - s.x) * Math.min(1, dt * 8);
        s.y += (ty - s.y) * Math.min(1, dt * 8);

        s.cd -= dt;
        if (s.cd > 0) return;
        const t = world.spatial.nearest(s.x, s.y, LING_RANGE);
        if (!t) {
            s.cd = 0.2;
            return;
        }
        s.cd = s.interval;
        world.stats.hits++;
        world.damage.resolve(world, p, p, t, p.atk * s.dmg, t.x - s.x, t.y - s.y, s.skillId);
    }

    /** 鸦灵：朝目标冲刺，撞到就结算。返回 false = 该消失了。 */
    private crow (world: World, p: Entity, s: Summon, dt: number): boolean {
        s.life -= dt;
        if (s.life <= 0) return false;
        if (s.hitCd > 0) s.hitCd -= dt;
        let t: Entity | null = null;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.id !== s.targetId) continue;
            if (e.alive) t = e;
            break;
        }
        if (!t) {
            t = world.spatial.nearest(s.x, s.y, CROW_RANGE);
            s.targetId = t ? t.id : 0;
        }
        if (!t) return s.persist > 0; // 没目标：觉醒鸦群原地待命，普通鸦灵直接消失
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= t.radius + 16) {
            if (s.hitCd > 0) return true; // 贴身等待下一次啄击（持续型鸦灵的节奏）
            s.hitCd = s.interval > 0 ? s.interval : 1;
            world.stats.hits++;
            const trait = world.cfg.get<PlayerRow>('player', p.refId).trait;
            const wetBonus = trait && trait.crowWetPct && world.tide.isWet(t)
                ? 1 + trait.crowWetPct : 1;
            world.damage.resolve(world, p, p, t, p.atk * s.dmg * wetBonus, dx, dy, s.skillId);
            // 撞完就消失；觉醒「鸦潮」带 persist 时换目标继续冲
            if (s.persist <= 0) return false;
            s.targetId = 0;
            return true;
        }
        s.angle = Math.atan2(dy, dx);
        s.x += (dx / d) * CROW_SPEED * dt;
        s.y += (dy / d) * CROW_SPEED * dt;
        return true;
    }

    // ───────── 工具 ─────────

    private burst (world: World, skin: string, x: number, y: number, radius: number, life: number): void {
        world.fxOnce.push({
            id: world.nextFxId(), kind: 'burst', skin,
            x, y, radius, angle: 0, length: 0, life, maxLife: life,
        });
    }

    private randomEnemy (world: World, maxR: number, from?: Entity): Entity | null {
        const cx = from ? from.x : (world.player ? world.player.x : 0);
        const cy = from ? from.y : (world.player ? world.player.y : 0);
        world.spatial.queryCircle(cx, cy, maxR, hits);
        if (hits.length === 0) return null;
        return hits[Math.floor(world.rng.next() * hits.length) % hits.length];
    }

    private farthestEnemy (world: World, p: Entity, maxR: number): Entity | null {
        let best: Entity | null = null;
        let bestD = -1;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive) continue;
            const dx = e.x - p.x;
            const dy = e.y - p.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > maxR * maxR) continue;
            if (d2 > bestD) {
                bestD = d2;
                best = e;
            }
        }
        return best;
    }
}
