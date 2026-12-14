// 状态系统（工作流 B7）：减速 / 冻结 / 眩晕 / 易伤 / 持续伤害的计时与跳伤。
//
// 破绽（GDD 16.4）：冻结、眩晕、减速中的敌人 world.isExposed() = true，伤害 ×1.15。
// 领域层只维护数字，不做表现（冰冻贴图 / 飘字由表现层按实体字段画）。
import type { Entity } from '../Entity';
import type { System } from '../System';
import type { World } from '../World';

/** 持续伤害跳伤间隔（秒） */
const DOT_TICK = 0.5;

export class StatusSystem implements System {
    readonly name = 'status';

    update (world: World, dt: number): void {
        const p = world.player;
        if (p && p.curseT > 0) p.curseT -= dt;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive) continue;

            if (e.slowTime > 0) {
                e.slowTime -= dt;
                if (e.slowTime <= 0) e.slowPct = 0;
            }
            if (e.freezeTime > 0) e.freezeTime -= dt;
            if (e.stunTime > 0) e.stunTime -= dt;
            if (e.frostTime > 0) {
                e.frostTime -= dt;
                if (e.frostTime <= 0) e.frostStacks = 0;
            }
            if (e.vulnTime > 0) {
                e.vulnTime -= dt;
                if (e.vulnTime <= 0) e.vulnPct = 0;
            }

            if (e.dotTime > 0) {
                e.dotTime -= dt;
                e.dotAcc += dt;
                if (e.dotAcc >= DOT_TICK) {
                    e.dotAcc -= DOT_TICK;
                    // 跳伤按「每秒倍率 × 叠层 × 间隔」结算，归属玩家（可暴击）
                    if (p && e.alive) {
                        world.damage.resolve(world, p, p, e, p.atk * e.dotDps * e.dotStacks * DOT_TICK, p.x - e.x, p.y - e.y, 'dot');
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
    slow (e: Entity, pct: number, time: number): void {
        if (pct <= 0 || time <= 0) return;
        if (e.slowTime <= 0 || pct >= e.slowPct) e.slowPct = pct;
        if (time > e.slowTime) e.slowTime = time;
    }

    /** 冻结（可选易伤）。 */
    freeze (e: Entity, time: number, vulnPct: number): void {
        // 潮主控制效果 ×50%（GDD 7.4）
        if (e.tier === 'boss') time *= 0.5;
        if (time > e.freezeTime) e.freezeTime = time;
        if (vulnPct > 0) {
            if (vulnPct >= e.vulnPct) e.vulnPct = vulnPct;
            if (time > e.vulnTime) e.vulnTime = time;
        }
    }

    stun (e: Entity, time: number): void {
        if (e.tier === 'boss') time *= 0.5;
        if (time > e.stunTime) e.stunTime = time;
    }

    /** 持续伤害：同一来源的 dot 叠层（上限 maxStacks），取更强的每秒倍率。 */
    dot (e: Entity, dps: number, time: number, maxStacks: number): void {
        if (dps <= 0 || time <= 0) return;
        if (e.dotTime <= 0 || e.dotDps <= 0) {
            e.dotDps = dps;
            e.dotStacks = 1;
        } else {
            if (dps > e.dotDps) e.dotDps = dps;
            e.dotStacks = Math.min(maxStacks, e.dotStacks + 1);
        }
        if (time > e.dotTime) e.dotTime = time;
    }
}
