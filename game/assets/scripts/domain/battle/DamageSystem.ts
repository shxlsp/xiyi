// 伤害结算（工作流 B6）：唯一入口（GDD 16.4）。
//
// 顺序：暴击 → 背击 → 破绽 → 目标减伤 → 扣血 → 事件（飘字按标记上色）→ 埋点。
// 翼能振羽挂在护盾吸收之前（GDD 4.6.1）；潮位修正由各 System 在速度/技能处读 TideModifiers。
import { CoreRow, PlayerRow } from '../../data/tables';
import { Entity } from './Entity';
import { World } from './World';

export interface DamageResult {
    amount: number;
    crit: boolean;
    back: boolean;
    exposed: boolean;
    killed: boolean;
}

export class DamageSystem {
    // 结果对象每次新建：振羽会在结算中递归 resolve 敌人，复用对象会污染外层 killed

    /**
     * @param attacker 伤害归属者（玩家的伤害吃暴击率；敌人打玩家时传 null）
     * @param src      伤害来源实体（子弹 / 敌人），背击判定用它的运动方向
     * @param dst      受击者
     * @param base     结算前的基础伤害
     * @param dirX     伤害来向（可选）。近战没有飞行方向，由调用方传「攻击者 → 目标」方向；
     *                 不传则用 src 的速度方向
     * @param source   埋点来源（玩家掉血分类：contact / bullet / telegraph / zone / dash）
     */
    resolve (world: World, attacker: Entity | null, src: Entity, dst: Entity, base: number, dirX?: number, dirY?: number, source?: string): DamageResult {
        const core = world.cfg.get<CoreRow>('core', 'core');
        const r: DamageResult = { amount: 0, crit: false, back: false, exposed: false, killed: false };

        let amount = base;

        // 0) 攻击加成（被动「潮力」等汇总到 attacker.dmgPct）
        if (attacker && attacker.dmgPct) amount *= 1 + attacker.dmgPct;

        // 1) 暴击（只有玩家的伤害吃暴击率；有效暴击率已含天赋；分裂小箭默认不暴击）
        if (attacker && attacker.kind === 'player' && !src.noCrit) {
            if (world.rng.chance(attacker.critRate)) {
                r.crit = true;
                amount *= attacker.critMult;
            }
        }

        // 无敌（阶段转换 1s / 潜渊）：伤害为 0
        if (dst.invulnT > 0) {
            r.amount = 0;
            return r;
        }

        // 玩家受击无敌窗口（hurtCooldown）：窗口内后续伤害为 0，
        // 防止弹幕 / 落羽多段同帧把人瞬间融化（接触伤害原本就有此口径，现统一到结算入口）
        if (dst.kind === 'player' && dst.hurtLock > 0) {
            r.amount = 0;
            return r;
        }

        // 2) 背击：伤害来向与目标朝向同向 → 打在背后
        if (dst.kind === 'enemy') {
            const dx = dirX !== undefined ? dirX : src.vx;
            const dy = dirY !== undefined ? dirY : src.vy;
            const sp = Math.sqrt(dx * dx + dy * dy);
            if (sp > 0) {
                const dot = (dx * dst.facingX + dy * dst.facingY) / sp;
                if (dot > core.backCos) {
                    r.back = true;
                    amount *= dst.backMult > 0 ? dst.backMult : core.backMult;
                }
            }
        }

        // 2.5) 正面减伤（GDD 07：铁甲潮蟹正面 -30%，背击绕过）
        if (dst.kind === 'enemy' && dst.frontReduce > 0 && !r.back) {
            amount *= 1 - dst.frontReduce;
        }

        // 3) 破绽：冻结 / 眩晕 / 减速（状态系统 B7 接入后由 world.isExposed 判定）
        if (world.isExposed(dst)) {
            r.exposed = true;
            amount *= core.exposedMult;
        }

        // 3.5) 易伤（凝潮觉醒「永冻之潮」：冻结期间受伤害 +30%）
        if (dst.vulnPct > 0) amount *= 1 + dst.vulnPct;

        // 4) 目标减伤
        amount *= 1 - dst.armor / (dst.armor + core.armorK);
        amount = Math.max(core.minDamage, Math.round(amount));
        r.amount = amount;

        // 4.5) 翼能振羽：玩家受击自动消耗 1 格减伤 60% + 击退 + 0.4s 无敌（GDD 4.6.1）
        if (dst.kind === 'player' && amount > 0) {
            amount = world.wing.tryBlock(world, dst, amount);
            r.amount = amount;
        }

        // 5) 护盾先吸收（【潮佑】）
        if (dst.shield > 0) {
            const absorbed = dst.shield >= amount ? amount : dst.shield;
            dst.shield -= absorbed;
            amount -= absorbed;
            if (amount <= 0) {
                r.amount = 0;
                world.events.emit('DamageDealt', {
                    srcId: src.id, dstId: dst.id, dstKind: dst.kind, amount: 0,
                    crit: r.crit, back: r.back, exposed: r.exposed, killed: false,
                    source: source || '', dstTier: dst.tier || '', x: dst.x, y: dst.y,
                });
                return r;
            }
        }

        // 6) 扣血（共享血量组：整组一起扣、一起死）
        const group = dst.hpGroup > 0 ? world.hpGroups.get(dst.hpGroup) : undefined;
        if (group) {
            group.hp -= amount;
            const dead = group.hp <= 0;
            for (let i = 0; i < group.members.length; i++) {
                const m = group.members[i];
                if (!m.alive) continue;
                m.hp = dead ? 0 : group.hp;
            }
            r.killed = dead;
        } else {
            dst.hp -= amount;
            if (dst.hp <= 0) {
                dst.hp = 0;
                r.killed = true;
            }
        }

        if (dst.kind === 'enemy') world.stats.damageDealt += amount;
        else if (dst.kind === 'player') {
            world.stats.damageTaken += amount;
            if (amount > 0) {
                world.wing.onHurt();
                const pr = world.cfg.get<PlayerRow>('player', dst.refId);
                dst.hurtLock = Math.max(dst.hurtLock, pr.hurtCooldown);
                world.stats.hurtCount++;
                const key = source || (src.kind === 'bullet' ? 'bullet' : 'contact');
                world.stats.damageBySource[key] = (world.stats.damageBySource[key] || 0) + amount;
            }
        }

        world.events.emit('DamageDealt', {
            srcId: src.id,
            dstId: dst.id,
            dstKind: dst.kind,
            amount,
            crit: r.crit,
            back: r.back,
            exposed: r.exposed,
            killed: r.killed,
            source: source || '',
            dstTier: dst.tier || '',
            x: dst.x,
            y: dst.y,
        });

        if (r.killed) {
            if (group) {
                for (let i = 0; i < group.members.length; i++) {
                    const m = group.members[i];
                    if (m.alive) world.kill(m);
                }
            } else {
                world.kill(dst);
            }
        }
        return r;
    }
}
