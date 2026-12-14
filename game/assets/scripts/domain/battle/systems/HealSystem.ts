// 回血来源（第二包）：篝火休息点 + 翼能满格再生。
// 另外两个来源不在这里：击杀潮孽回血在 World.onTierDeath，治疗鱼 / 升级走 healPlayer 记账。
//
// 篝火是休息房（GDD 08 章篝火三选一回复 50%、涨潮降至 30%）在单层竞技场流程下的适配：
// 场内散布休息点，站进半径持续回血、每堆总量有预算（core.heal.campfireBudgetPct），
// 涨潮回复倍率 campfireHighTideMult（0.6 = 50%→30% 的软取舍）。
// 第三包状态机（Sato 试玩要求「不能无限烤」）：
// burning 燃烧回血（火苗强度 ∝ 剩余预算，表现层读 budget/maxBudget）
// → 预算耗尽 out 熄灭（发 CampfireOut，CD 内不能回血）
// → CD（core.heal.campfireCdSec）结束复燃恢复预算（发 CampfireRelight）
// 翼能满格再生奖励「攒着格子不挨打」，与溯光满格移速同向。
import type { CoreRow} from '../../../data/tables';
import type { System} from '../System';
import type { World} from '../World';

export class HealSystem implements System {
readonly name = 'heal';

update (world: World, dt: number): void {
const p = world.player;
const cfg = world.cfg.get<CoreRow>('core', 'core').heal;

// 篝火状态机：熄灭 CD 递减 → 复燃（玩家死活不影响篝火自己的时钟）
for (let i = 0; i < world.campfires.length; i++) {
const f = world.campfires[i];
if (f.state!== 'out') continue;
f.cdT -= dt;
if (f.cdT <= 0) {
f.state = 'burning';
f.cdT = 0;
f.budget = f.maxBudget;
world.events.emit('CampfireRelight', { id: f.id, x: f.x, y: f.y});
}
}

if (!p ||!p.alive) return;

// 篝火回血：燃烧中 + 半径内 + 有预算 + 未满血才消耗预算
if (p.hp < p.maxHp) {
const tideMult = world.tide.state === 'high'? cfg.campfireHighTideMult: 1;
for (let i = 0; i < world.campfires.length; i++) {
const f = world.campfires[i];
if (f.state!== 'burning' || f.budget <= 0) continue;
const dx = p.x - f.x;
const dy = p.y - f.y;
if (dx * dx + dy * dy > f.radius * f.radius) continue;
const want = p.maxHp * cfg.campfireRatePct * tideMult * dt;
const actual = world.healPlayer(Math.min(want, f.budget), 'campfire', true);
f.budget -= actual;
if (f.budget <= 0) {
f.budget = 0;
f.state = 'out';
f.cdT = cfg.campfireCdSec;
world.events.emit('CampfireOut', { id: f.id, x: f.x, y: f.y, cdSec: cfg.campfireCdSec});
}
break; // 同时只吃一堆篝火
}
}

// 翼能满格缓慢回血
if (cfg.wingFullRegenPct > 0 && p.hp < p.maxHp && world.wing.isFull(world)) {
world.healPlayer(p.maxHp * cfg.wingFullRegenPct * dt, 'wingFull', true);
}
}
}
