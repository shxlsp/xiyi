// 休息房三选一（第四包）：玩家首次进入某堆燃烧中篝火半径时触发一次三选一
// （回血 / 攻击强化 / 潮币，数值 core.rest），本堆篝火此后不再触发。
// 与篝火持续回血（HealSystem 预算+CD）并存：三选一是一次性奖励，烤火回血照常。
//
// 触发后挂 world.pendingRestChoice 并发 RestChoiceOffer 事件；世界不自动暂停
// （与技能三选一不同，避免打断烤火/战斗节奏），view 弹 UI 时自行 world.paused = true，
// 选定后调用 world.chooseRest(index)；无头 bot 用 world.autoChooseRest()（默认回血）。
// pending 未选定时不再触发其它篝火——view 必须给出选择，不提供取消。
import type { CoreRow } from '../../../data/tables';
import type { RestOption } from '../Events';
import type { System } from '../System';
import type { World } from '../World';

/** 挂起中的休息三选一（world.pendingRestChoice） */
export interface PendingRestChoice {
    campfireId: number;
    x: number;
    y: number;
    options: RestOption[];
}

/** 按 core.rest 构建三选项（顺序固定：0 回血 / 1 攻击 / 2 潮币，bot 默认选 0） */
export function buildRestOptions (world: World): RestOption[] {
    const cfg = world.cfg.get<CoreRow>('core', 'core').rest;
    return [
        {
            id: 'heal',
            name: '篝火休整',
            text: '回复 ' + Math.round(cfg.healPct * 100) + '% 最大生命',
            value: cfg.healPct,
        },
        {
            id: 'atk',
            name: '磨砺羽刃',
            text: '本局攻击 +' + Math.round(cfg.atkPct * 100) + '%',
            value: cfg.atkPct,
        },
        {
            id: 'coins',
            name: '拾取潮币',
            text: '获得 ' + cfg.coins + ' 潮币',
            value: cfg.coins,
        },
    ];
}

export class RestSystem implements System {
    readonly name = 'rest';

    update (world: World, _dt: number): void {
        const p = world.player;
        if (!p || !p.alive || world.pendingRestChoice) return;
        for (let i = 0; i < world.campfires.length; i++) {
            const f = world.campfires[i];
            if (f.restUsed || f.state !== 'burning') continue;
            const dx = p.x - f.x;
            const dy = p.y - f.y;
            if (dx * dx + dy * dy > f.radius * f.radius) continue;
            // 触发即标记用掉：离开半径再回来、或熄灭复燃，都不再触发本堆
            f.restUsed = true;
            const options = buildRestOptions(world);
            world.pendingRestChoice = { campfireId: f.id, x: f.x, y: f.y, options };
            world.events.emit('RestChoiceOffer', {
                campfireId: f.id, x: f.x, y: f.y, options,
            });
            break;
        }
    }
}
