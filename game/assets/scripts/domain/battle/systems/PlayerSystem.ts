// 玩家移动（工作流 B3）：摇杆方向 → 速度 → 位置，夹在战场边界内。
import { setBaseAction } from '../Entity';
import type { PlayerRow } from '../../../data/tables';
import type { System } from '../System';
import type { World } from '../World';

function clamp (v: number, lo: number, hi: number): number {
    return v < lo ? lo : (v > hi ? hi : v);
}

export class PlayerSystem implements System {
    readonly name = 'player';

    update (world: World, dt: number): void {
        const p = world.player;
        if (!p || !p.alive) return;
        let mx = world.input.moveX;
        let my = world.input.moveY;
        let len = Math.sqrt(mx * mx + my * my);
        if (len > 1) {
            mx /= len;
            my /= len;
            len = 1;
        }

        // 移速读实体（角色基础 × 天赋百分比）× 潮位修正 × 翼能满格增益
        const speed = p.moveSpeed * world.tide.playerSpeedMult(p) * world.wing.speedMult(world);
        p.vx = mx * speed;
        p.vy = my * speed;
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        const a = world.arena;
        p.x = clamp(p.x, a.minX + p.radius, a.maxX - p.radius);
        p.y = clamp(p.y, a.minY + p.radius, a.maxY - p.radius);
        world.collideWalls(p);

        if (len > 0.01) {
            p.facingX = mx / len;
            p.facingY = my / len;
            if (mx > 0.01) p.flip = 1;
            else if (mx < -0.01) p.flip = -1;
        }

        setBaseAction(p, len > 0.01 ? 'move' : 'idle');

        if (p.hurtLock > 0) p.hurtLock -= dt;

        // 特质：低血护甲（【老练】）+ 周期护盾（【潮佑】）
        const trait = world.cfg.get<PlayerRow>('player', p.refId).trait;
        if (trait) {
            if (trait.lowHpArmor) {
                const low = p.hp < p.maxHp * trait.lowHpArmor.below;
                p.armor = p.baseArmor + (low ? trait.lowHpArmor.add : 0);
            }
            // 【吞噬】涨潮每秒回血（GDD 4.5.4）
            if (trait.regenHighTidePct && world.tide.state === 'high' && p.hp < p.maxHp) {
                world.healPlayer(p.maxHp * trait.regenHighTidePct * dt, 'trait', true);
            }
            if (trait.shield) {
                p.shieldTimer -= dt;
                if (p.shieldTimer <= 0) {
                    p.shieldTimer = trait.shield.interval;
                    p.shieldMax = Math.round(p.maxHp * trait.shield.pct);
                    p.shield = p.shieldMax;
                }
            }
        }
    }
}
