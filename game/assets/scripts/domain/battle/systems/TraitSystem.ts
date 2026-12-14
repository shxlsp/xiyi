// 角色特质（GDD 5.4，第二包接入）：
//   沉潮【引潮】周期漩涡在本系统推进；
//   溯光【顺风】连发 / 穿透在 WeaponSystem、满格移速在 WingSystem；
//   拾骨【鸦群】击杀 / 拾残羽召鸦灵在 World.spawnTraitCrow，残羽掉落在 World.onKill / BulletSystem；
//   衔霜【凝霜】霜印叠层与引爆在 BulletSystem，层数衰减在 StatusSystem。
// 参数全部来自 player.json 的 trait 对象，代码里不写数值。
import type { PlayerRow } from '../../../data/tables';
import type { System } from '../System';
import type { World } from '../World';

export class TraitSystem implements System {
    readonly name = 'trait';

    /** 【引潮】下一次漩涡倒计时与当前漩涡剩余 */
    private vortexCd = 0;
    private vortexT = 0;
    private vortexRadius = 0;

    update (world: World, dt: number): void {
        const p = world.player;
        if (!p || !p.alive) return;
        const trait = world.cfg.get<PlayerRow>('player', p.refId).trait;
        if (!trait || !trait.vortex) return;
        const v = trait.vortex;

        if (this.vortexT > 0) {
            this.vortexT -= dt;
            // 漩涡：半径内敌人拉向玩家 + 减速（涨潮半径 +highTideRadiusPct）
            const list = world.entities;
            for (let i = 0; i < list.length; i++) {
                const e = list[i];
                if (e.kind !== 'enemy' || !e.alive) continue;
                const dx = p.x - e.x;
                const dy = p.y - e.y;
                const d = Math.sqrt(dx * dx + dy * dy);
                if (d > this.vortexRadius || d < 6) continue;
                const step = Math.min(d, v.pull * dt);
                e.x += (dx / d) * step;
                e.y += (dy / d) * step;
                world.status.slow(e, v.slowPct, v.slowTime);
            }
            world.fxFrame.push({
                id: 900001, kind: 'ring', skin: 'fx:xuanwo',
                x: p.x, y: p.y, radius: this.vortexRadius, angle: 0, length: 0,
                life: this.vortexT, maxLife: v.dur,
            });
            return;
        }

        this.vortexCd -= dt;
        if (this.vortexCd <= 0) {
            this.vortexCd = v.interval;
            this.vortexT = v.dur;
            this.vortexRadius = v.radius * (world.tide.state === 'high' ? 1 + v.highTideRadiusPct : 1);
            world.events.emit('TraitVortex', { x: p.x, y: p.y, radius: this.vortexRadius });
        }
    }
}
