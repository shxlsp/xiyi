// 战斗事件（工作流 A8）。领域层广播、表现层 / 埋点 / 存档订阅。
//
// 约定：高频事件（子弹命中、移动）走系统内直接调用，只有「需要外部感知」的才广播。
import { EntityKind } from './Entity';

export interface DamageDealtEvent {
    srcId: number;
    dstId: number;
    dstKind: EntityKind;
    /** 结算后的实际伤害 */
    amount: number;
    crit: boolean;
    back: boolean;
    exposed: boolean;
    killed: boolean;
    /** 伤害来源：技能 id / weapon / dot / wing / contact 等（第八包受击音效分类用） */
    source?: string;
    /** 受击者层级 minion/elite/boss（第八包反馈强度） */
    dstTier?: string;
    x: number;
    y: number;
}

export interface EntityDiedEvent {
    id: number;
    kind: EntityKind;
    refId: string;
    x: number;
    y: number;
}

export interface BulletFiredEvent {
    id: number;
    x: number;
    y: number;
}

export interface PickupCollectedEvent {
    id: number;
    value: number;
    /** xp / heal / coin */
    kind: string;
    x: number;
    y: number;
}

export interface LevelUpEvent {
    level: number;
}

export interface MeleeSwungEvent {
    x: number;
    y: number;
    angle: number;
    range: number;
    arc: number;
}

export interface SplashEvent {
    x: number;
    y: number;
    radius: number;
}

export interface RunEndedEvent {
    result: 'defeat' | 'timeout';
    time: number;
}

export interface TideWarnEvent {
    from: string;
    to: string;
    warnTime: number;
}

export interface TideChangedEvent {
    from: string;
    to: string;
    /** 潮主召雾 / 掀潮强制改潮位 */
    forced: boolean;
    /** 掀潮：全场水域 */
    fullField: boolean;
}

export interface WingChargedEvent {
    cells: number;
    maxCells: number;
}

export interface WingFlapEvent {
    x: number;
    y: number;
    cellsLeft: number;
}

/** 篝火预算耗尽熄灭（第三包）：进入 CD，期间不能回血 */
export interface CampfireOutEvent {
    id: number;
    x: number;
    y: number;
    cdSec: number;
}

/** 篝火 CD 结束复燃（第三包）：预算恢复 */
export interface CampfireRelightEvent {
    id: number;
    x: number;
    y: number;
}

/** 休息房三选一选项（第四包）：数值来自 core.rest，view 只展示与回传下标 */
export interface RestOption {
    id: 'heal' | 'atk' | 'coins';
    name: string;
    text: string;
    /** heal = 回复比例；atk = ATK 提升比例；coins = 潮币数量 */
    value: number;
}

/**
 * 休息房三选一触发（第四包）：玩家首次进入某堆燃烧中篝火半径时发一次，
 * 本堆篝火此后不再触发。世界不自动暂停，view 弹 UI 时自行 world.paused = true，
 * 玩家选定后调用 world.chooseRest(index)（bot 用 world.autoChooseRest() 默认回血）。
 */
export interface RestChoiceOfferEvent {
    campfireId: number;
    x: number;
    y: number;
    options: RestOption[];
}

/** 休息房三选一已选定（第四包） */
export interface RestChoiceChosenEvent {
    campfireId: number;
    optionId: 'heal' | 'atk' | 'coins';
}

/** 无尽模式进入新一波（第四包）：wave 从 1 起，刷怪强度/数量按 core.endless 递增 */
export interface EndlessWaveEvent {
    wave: number;
    time: number;
}

export interface BattleEvents {
    DamageDealt: DamageDealtEvent;
    EntityDied: EntityDiedEvent;
    BulletFired: BulletFiredEvent;
    PickupCollected: PickupCollectedEvent;
    LevelUp: LevelUpEvent;
    MeleeSwung: MeleeSwungEvent;
    Splash: SplashEvent;
    RunEnded: RunEndedEvent;
    TideWarn: TideWarnEvent;
    TideChanged: TideChangedEvent;
    WingCharged: WingChargedEvent;
    WingFlap: WingFlapEvent;
    CampfireOut: CampfireOutEvent;
    CampfireRelight: CampfireRelightEvent;
    RestChoiceOffer: RestChoiceOfferEvent;
    RestChoiceChosen: RestChoiceChosenEvent;
    EndlessWave: EndlessWaveEvent;
    [key: string]: any;
}
