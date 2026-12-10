"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PlayerSystem = void 0;
// 玩家移动（工作流 B3）：摇杆方向 → 速度 → 位置，夹在战场边界内。
const Entity_1 = require("../Entity");
function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}
class PlayerSystem {
    constructor() {
        this.name = 'player';
    }
    update(world, dt) {
        const p = world.player;
        if (!p || !p.alive)
            return;
        let mx = world.input.moveX;
        let my = world.input.moveY;
        let len = Math.sqrt(mx * mx + my * my);
        if (len > 1) {
            mx /= len;
            my /= len;
            len = 1;
        }
        // 移速读实体（角色基础 × 天赋百分比），不再读表
        p.vx = mx * p.moveSpeed;
        p.vy = my * p.moveSpeed;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const a = world.arena;
        p.x = clamp(p.x, a.minX + p.radius, a.maxX - p.radius);
        p.y = clamp(p.y, a.minY + p.radius, a.maxY - p.radius);
        if (len > 0.01) {
            p.facingX = mx / len;
            p.facingY = my / len;
            if (mx > 0.01)
                p.flip = 1;
            else if (mx < -0.01)
                p.flip = -1;
        }
        (0, Entity_1.setBaseAction)(p, len > 0.01 ? 'move' : 'idle');
        if (p.hurtLock > 0)
            p.hurtLock -= dt;
        // 特质：低血护甲（【老练】）+ 周期护盾（【潮佑】）
        const trait = world.cfg.get('player', p.refId).trait;
        if (trait) {
            if (trait.lowHpArmor) {
                const low = p.hp < p.maxHp * trait.lowHpArmor.below;
                p.armor = p.baseArmor + (low ? trait.lowHpArmor.add : 0);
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
exports.PlayerSystem = PlayerSystem;
