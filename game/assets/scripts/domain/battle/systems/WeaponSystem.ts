// 自动攻击（工作流 B4）：冷却好了就在射程内索敌开火。
//
// 两种武器形态（表里 kind 字段）：
//   projectile —— 朝目标出子弹（追踪 / 溅射 / 击退由武器行给）
//   melee     —— 不产生子弹实体，直接结算扇形（meleeArcDeg=0 时只打最近一个）
// 索敌走 SpatialIndex.nearest（方案 4.6.2）。
import type { PlayerRow } from '../../../data/tables';
import { Entity, playAction } from '../Entity';
import type { System } from '../System';
import type { World } from '../World';

const inArc: Entity[] = [];

export class WeaponSystem implements System {
    readonly name = 'weapon';

    update (world: World, dt: number): void {
        const p = world.player;
        if (!p || !p.alive) return;
        const w = world.cfg.get<PlayerRow>('player', p.refId).weapon;

        if (p.cooldown > 0) {
            p.cooldown -= dt;
            return;
        }

        const target = world.spatial.nearest(p.x, p.y, w.range);
        if (!target) return;

        p.cooldown = w.cooldown;
        const base = Math.atan2(target.y - p.y, target.x - p.x);
        if (target.x > p.x + 0.01) p.flip = 1;
        else if (target.x < p.x - 0.01) p.flip = -1;
        playAction(p, 'attack', w.attackActionTime);

        if (w.kind === 'melee') {
            world.stats.shots++; // 近战没有子弹实体，这里手动记一次出手
            this.melee(world, p, w, target, base);
            return;
        }
        if (!w.bulletId) return;

        const trait = world.cfg.get<PlayerRow>('player', p.refId).trait;
        // 溯光【顺风】：羽镖概率连发 2 支（第二支小角度偏移）
        let count = w.count;
        if (trait && trait.doubleShotChance && world.rng.chance(trait.doubleShotChance)) count += 1;
        const step = w.spreadDeg * Math.PI / 180;
        for (let i = 0; i < count; i++) {
            const offset = count > 1 ? (i - (count - 1) / 2) * (step > 0 ? step : 0.12) : 0;
            const b = world.spawnBullet(w.bulletId, p, base + offset, w.damageMult, w);
            // 鹭喙羽镖概率穿透 1 个目标；霜羽挂霜印；骨羽弹命中掉残羽
            if (trait && trait.pierceChance && world.rng.chance(trait.pierceChance)) b.pierce += 1;
            if (trait && trait.frost) b.frostMark = true;
            if (trait && trait.featherDropChance) b.featherChance = trait.featherDropChance;
        }
    }

    /** 近战：扇形内所有敌人一起结算；弧度 0 时只打最近一个。 */
    private melee (world: World, p: Entity, w: PlayerRow['weapon'], target: Entity, base: number): void {
        inArc.length = 0;
        if (w.meleeArcDeg > 0) {
            world.spatial.queryCircle(p.x, p.y, w.range, inArc);
            const half = w.meleeArcDeg * Math.PI / 360;
            let n = 0;
            for (let i = 0; i < inArc.length; i++) {
                const e = inArc[i];
                if (!e.alive) continue;
                let diff = Math.atan2(e.y - p.y, e.x - p.x) - base;
                while (diff > Math.PI) diff -= Math.PI * 2;
                while (diff < -Math.PI) diff += Math.PI * 2;
                if (diff <= half && diff >= -half) inArc[n++] = e;
            }
            inArc.length = n;
        } else {
            inArc.push(target);
        }

        for (let i = 0; i < inArc.length; i++) {
            const e = inArc[i];
            if (!e.alive) continue;
            const dx = e.x - p.x;
            const dy = e.y - p.y;
            const d = Math.sqrt(dx * dx + dy * dy);
            // 近战没有飞行方向，背击判定用「玩家 → 目标」方向
            world.stats.hits++;
            world.damage.resolve(world, p, p, e, p.atk * w.damageMult, dx, dy, 'weapon');
            if (w.knockback > 0 && e.alive && d > 0.001) {
                world.push(e, (dx / d) * w.knockback, (dy / d) * w.knockback);
            }
        }
        world.events.emit('MeleeSwung', { x: p.x, y: p.y, angle: base, range: w.range, arc: w.meleeArcDeg });
    }
}
