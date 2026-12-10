"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WeaponSystem = void 0;
const Entity_1 = require("../Entity");
const inArc = [];
class WeaponSystem {
    constructor() {
        this.name = 'weapon';
    }
    update(world, dt) {
        const p = world.player;
        if (!p || !p.alive)
            return;
        const w = world.cfg.get('player', p.refId).weapon;
        if (p.cooldown > 0) {
            p.cooldown -= dt;
            return;
        }
        const target = world.spatial.nearest(p.x, p.y, w.range);
        if (!target)
            return;
        p.cooldown = w.cooldown;
        const base = Math.atan2(target.y - p.y, target.x - p.x);
        if (target.x > p.x + 0.01)
            p.flip = 1;
        else if (target.x < p.x - 0.01)
            p.flip = -1;
        (0, Entity_1.playAction)(p, 'attack', w.attackActionTime);
        if (w.kind === 'melee') {
            world.stats.shots++; // 近战没有子弹实体，这里手动记一次出手
            this.melee(world, p, w, target, base);
            return;
        }
        if (!w.bulletId)
            return;
        const step = w.spreadDeg * Math.PI / 180;
        for (let i = 0; i < w.count; i++) {
            const offset = w.count > 1 ? (i - (w.count - 1) / 2) * step : 0;
            world.spawnBullet(w.bulletId, p, base + offset, w.damageMult, w);
        }
    }
    /** 近战：扇形内所有敌人一起结算；弧度 0 时只打最近一个。 */
    melee(world, p, w, target, base) {
        inArc.length = 0;
        if (w.meleeArcDeg > 0) {
            world.spatial.queryCircle(p.x, p.y, w.range, inArc);
            const half = w.meleeArcDeg * Math.PI / 360;
            let n = 0;
            for (let i = 0; i < inArc.length; i++) {
                const e = inArc[i];
                if (!e.alive)
                    continue;
                let diff = Math.atan2(e.y - p.y, e.x - p.x) - base;
                while (diff > Math.PI)
                    diff -= Math.PI * 2;
                while (diff < -Math.PI)
                    diff += Math.PI * 2;
                if (diff <= half && diff >= -half)
                    inArc[n++] = e;
            }
            inArc.length = n;
        }
        else {
            inArc.push(target);
        }
        for (let i = 0; i < inArc.length; i++) {
            const e = inArc[i];
            if (!e.alive)
                continue;
            const dx = e.x - p.x;
            const dy = e.y - p.y;
            const d = Math.sqrt(dx * dx + dy * dy);
            // 近战没有飞行方向，背击判定用「玩家 → 目标」方向
            world.stats.hits++;
            world.damage.resolve(world, p, p, e, p.atk * w.damageMult, dx, dy);
            if (w.knockback > 0 && e.alive && d > 0.001) {
                world.push(e, (dx / d) * w.knockback, (dy / d) * w.knockback);
            }
        }
        world.events.emit('MeleeSwung', { x: p.x, y: p.y, angle: base, range: w.range, arc: w.meleeArcDeg });
    }
}
exports.WeaponSystem = WeaponSystem;
