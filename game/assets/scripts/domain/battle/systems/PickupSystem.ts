// 掉落与拾取（工作流 B9）。
//
// 方案 4.14：基础拾取范围 60px；进入磁力范围后自动飞向玩家；被动「引潮拾取」两范围各 +50%（P1）。
// 经验宝石 小 / 中 / 大 = 1 / 5 / 20 倍基础经验——现在只有小宝石，倍率来自 enemy.xp。
import type { CoreRow, DropRow, PlayerRow } from '../../../data/tables';
import type { System } from '../System';
import type { World } from '../World';

export class PickupSystem implements System {
    readonly name = 'pickup';

    update (world: World, dt: number): void {
        const p = world.player;
        if (!p || !p.alive) return;
        const row = world.cfg.get<PlayerRow>('player', p.refId);
        const core = world.cfg.get<CoreRow>('core', 'core');
        const list = world.entities;
        // 被动「引潮拾取」：拾取与磁力范围按 pickupPct 放大
        const pickR = row.pickupRange * (1 + p.pickupPct);
        const magnetR = row.magnetRange * (1 + p.pickupPct);

        for (let i = 0; i < list.length; i++) {
            const k = list[i];
            if (k.kind !== 'pickup' || k.gone) continue;

            const dx = p.x - k.x;
            const dy = p.y - k.y;
            const d2 = dx * dx + dy * dy;

            if (d2 <= pickR * pickR) {
                k.alive = false;
                k.gone = true;
                world.stats.pickups++;
                const dr = world.cfg.get<DropRow>('drop', k.refId);
                if (dr.kind === 'heal') {
                    const heal = Math.round(p.maxHp * (dr.value || 0.25));
                    p.hp = Math.min(p.maxHp, p.hp + heal);
                    world.events.emit('PlayerHealed', { amount: heal, x: p.x, y: p.y });
                } else if (dr.kind === 'coin') {
                    world.coins += dr.value || 1;
                } else {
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
