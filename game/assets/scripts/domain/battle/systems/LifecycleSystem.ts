// 生命周期：动作计时、死亡动画播完移除、单局计时。
import type { System } from '../System';
import type { World } from '../World';

export class LifecycleSystem implements System {
    readonly name = 'lifecycle';

    update (world: World, dt: number): void {
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.gone) continue;

            e.age += dt;
            e.actionTime += dt;

            if (e.actionLock > 0) {
                e.actionLock -= dt;
                if (e.actionLock <= 0 && e.alive) {
                    e.action = e.baseAction;
                    e.actionTime = 0;
                }
            }

            if (!e.alive) {
                e.removeIn -= dt;
                if (e.removeIn <= 0) e.gone = true;
            }
        }

        world.sweep();

        // 配了潮主的层：层末刷潮主（BossSystem），击杀潮主才通关，不再按时间结束
        // 无尽模式（第四包）：无时长上限，只以玩家死亡结束
        if (!world.ended && !world.endless && !world.run.boss && world.time >= world.run.duration) world.end('timeout');
    }
}
