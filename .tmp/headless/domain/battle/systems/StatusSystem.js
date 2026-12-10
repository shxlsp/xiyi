"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.StatusSystem = void 0;
/** 持续伤害跳伤间隔（秒） */
const DOT_TICK = 0.5;
class StatusSystem {
    constructor() {
        this.name = 'status';
    }
    update(world, dt) {
        const p = world.player;
        if (p && p.curseT > 0)
            p.curseT -= dt;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive)
                continue;
            if (e.slowTime > 0) {
                e.slowTime -= dt;
                if (e.slowTime <= 0)
                    e.slowPct = 0;
            }
            if (e.freezeTime > 0)
                e.freezeTime -= dt;
            if (e.stunTime > 0)
                e.stunTime -= dt;
            if (e.vulnTime > 0) {
                e.vulnTime -= dt;
                if (e.vulnTime <= 0)
                    e.vulnPct = 0;
            }
            if (e.dotTime > 0) {
                e.dotTime -= dt;
                e.dotAcc += dt;
                if (e.dotAcc >= DOT_TICK) {
                    e.dotAcc -= DOT_TICK;
                    // 跳伤按「每秒倍率 × 叠层 × 间隔」结算，归属玩家（可暴击）
                    if (p && e.alive) {
                        world.damage.resolve(world, p, p, e, p.atk * e.dotDps * e.dotStacks * DOT_TICK, p.x - e.x, p.y - e.y);
                    }
                }
                if (e.dotTime <= 0) {
                    e.dotDps = 0;
                    e.dotStacks = 0;
                    e.dotAcc = 0;
                }
            }
        }
    }
    // ───────── 施加（技能系统调用） ─────────
    /** 减速：取更强的减速比例，时长取更久。 */
    slow(e, pct, time) {
        if (pct <= 0 || time <= 0)
            return;
        if (e.slowTime <= 0 || pct >= e.slowPct)
            e.slowPct = pct;
        if (time > e.slowTime)
            e.slowTime = time;
    }
    /** 冻结（可选易伤）。 */
    freeze(e, time, vulnPct) {
        // 潮主控制效果 ×50%（GDD 7.4）
        if (e.tier === 'boss')
            time *= 0.5;
        if (time > e.freezeTime)
            e.freezeTime = time;
        if (vulnPct > 0) {
            if (vulnPct >= e.vulnPct)
                e.vulnPct = vulnPct;
            if (time > e.vulnTime)
                e.vulnTime = time;
        }
    }
    stun(e, time) {
        if (e.tier === 'boss')
            time *= 0.5;
        if (time > e.stunTime)
            e.stunTime = time;
    }
    /** 持续伤害：同一来源的 dot 叠层（上限 maxStacks），取更强的每秒倍率。 */
    dot(e, dps, time, maxStacks) {
        if (dps <= 0 || time <= 0)
            return;
        if (e.dotTime <= 0 || e.dotDps <= 0) {
            e.dotDps = dps;
            e.dotStacks = 1;
        }
        else {
            if (dps > e.dotDps)
                e.dotDps = dps;
            e.dotStacks = Math.min(maxStacks, e.dotStacks + 1);
        }
        if (time > e.dotTime)
            e.dotTime = time;
    }
}
exports.StatusSystem = StatusSystem;
