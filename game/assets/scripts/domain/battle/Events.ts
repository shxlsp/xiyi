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

export interface BattleEvents {
    DamageDealt: DamageDealtEvent;
    EntityDied: EntityDiedEvent;
    BulletFired: BulletFiredEvent;
    PickupCollected: PickupCollectedEvent;
    LevelUp: LevelUpEvent;
    MeleeSwung: MeleeSwungEvent;
    Splash: SplashEvent;
    RunEnded: RunEndedEvent;
    [key: string]: any;
}
