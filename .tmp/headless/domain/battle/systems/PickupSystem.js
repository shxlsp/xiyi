"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PickupSystem = void 0;
class PickupSystem {
    constructor() {
        this.name = 'pickup';
    }
    update(world, dt) {
        const p = world.player;
        if (!p || !p.alive)
            return;
        const row = world.cfg.get('player', p.refId);
        const core = world.cfg.get('core', 'core');
        const list = world.entities;
        // 被动「引潮拾取」：拾取与磁力范围按 pickupPct 放大
        const pickR = row.pickupRange * (1 + p.pickupPct);
        const magnetR = row.magnetRange * (1 + p.pickupPct);
        for (let i = 0; i < list.length; i++) {
            const k = list[i];
            if (k.kind !== 'pickup' || k.gone)
                continue;
            const dx = p.x - k.x;
            const dy = p.y - k.y;
            const d2 = dx * dx + dy * dy;
            if (d2 <= pickR * pickR) {
                k.alive = false;
                k.gone = true;
                world.stats.pickups++;
                const dr = world.cfg.get('drop', k.refId);
                if (dr.kind === 'heal') {
                    const heal = Math.round(p.maxHp * (dr.value || 0.25));
                    p.hp = Math.min(p.maxHp, p.hp + heal);
                    world.events.emit('PlayerHealed', { amount: heal, x: p.x, y: p.y });
                }
                else if (dr.kind === 'coin') {
                    world.coins += dr.value || 1;
                }
                else {
                    world.addXp(k.value);
                }
                world.events.emit('PickupCollected', { id: k.id, value: k.value, kind: dr.kind, x: k.x, y: k.y });
                continue;
            }
            if (k.flying || d2 <= magnetR * magnetR) {
                k.flying = true;
                const d = Math.sqrt(d2);
                if (d > 0.001) {
                    const step = core.pickupFlySpeed * dt;
                    // 一步到位不越过玩家
                    const move = step < d ? step : d;
                    k.x += (dx / d) * move;
                    k.y += (dy / d) * move;
                    k.vx = (dx / d) * core.pickupFlySpeed;
                    k.vy = (dy / d) * core.pickupFlySpeed;
                }
            }
        }
    }
}
exports.PickupSystem = PickupSystem;
