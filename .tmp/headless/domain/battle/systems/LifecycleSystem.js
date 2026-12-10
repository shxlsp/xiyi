"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LifecycleSystem = void 0;
class LifecycleSystem {
    constructor() {
        this.name = 'lifecycle';
    }
    update(world, dt) {
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.gone)
                continue;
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
                if (e.removeIn <= 0)
                    e.gone = true;
            }
        }
        world.sweep();
        // 配了潮主的层：层末刷潮主（BossSystem），击杀潮主才通关，不再按时间结束
        if (!world.ended && !world.run.boss && world.time >= world.run.duration)
            world.end('timeout');
    }
}
exports.LifecycleSystem = LifecycleSystem;
