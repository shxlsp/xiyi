// 预警与区域（工作流 B8）：所有「会掉血的招式」必须先在这里注册预警。
//
// GDD 4.4 的硬约束：没有预警的伤害不允许存在。表现层只读 telegraph 列表画红圈 / 长条 / 扇形，
// 领域层在 warn 走完后按形状判定是否命中玩家。
//
// 形状：
//   circle —— 以 (x,y) 为圆心、r 为半径的圆（震地 / 落羽 / 毒雾区）
//   bar    —— 从 (x,y) 沿 ang 方向、len 长、width 宽的长条（冲撞 / 直线贯穿）
//   arc    —— 以 (x,y) 为圆心、半径 r、半角 arc 的扇形（钳击 / 横扫）
//
// 触发后（fired）：
//   zoneLife > 0 —— 变成持续区域（毒雾 dps / 安全区圈外 dps / 漩涡牵引）
//   dash         —— 触发时让 owner 沿长条冲撞（由 BossSystem 推进）
//   否则         —— 一次性伤害，结算完即移除
import type { Entity } from '../Entity';
import type { System } from '../System';
import type { World } from '../World';

export type TelegraphShape = 'circle' | 'bar' | 'arc';
export type TelegraphColor = 'red' | 'green' | 'white';

export interface Telegraph {
    id: number;
    shape: TelegraphShape;
    x: number;
    y: number;
    /** circle / arc 半径 */
    r: number;
    /** bar / arc 方向（弧度） */
    ang: number;
    /** bar 长度与宽度 */
    len: number;
    width: number;
    /** arc 半角（弧度） */
    arc: number;
    /** 预警总时长与已过时间 */
    warn: number;
    t: number;
    /** 一次性伤害（绝对值） */
    dmg: number;
    owner: Entity;
    color: TelegraphColor;
    /** 跟随 owner（自身红圈 / 钳击） */
    follow: boolean;
    /** 触发后变成持续区域：寿命 / 每秒伤害 / 是否「圈外才受伤」（安全区）/ 牵引速度 */
    zoneLife: number;
    zoneDps: number;
    safe: boolean;
    pullForce: number;
    /** 触发后 owner 沿长条冲撞：速度与撞墙眩晕 */
    dash: boolean;
    dashSpeed: number;
    dashStun: number;
    fired: boolean;
    /** 区域剩余寿命与跳伤计时 */
    life: number;
    tickAcc: number;
    done: boolean;
}

/** 区域跳伤间隔（秒） */
const ZONE_TICK = 0.5;

export function makeTelegraph (id: number, owner: Entity, shape: TelegraphShape, warn: number, dmg: number): Telegraph {
    return {
        id,
        shape,
        x: owner.x,
        y: owner.y,
        r: 0,
        ang: 0,
        len: 0,
        width: 0,
        arc: 0,
        warn,
        t: 0,
        dmg,
        owner,
        color: 'red',
        follow: false,
        zoneLife: 0,
        zoneDps: 0,
        safe: false,
        pullForce: 0,
        dash: false,
        dashSpeed: 0,
        dashStun: 0,
        fired: false,
        life: 0,
        tickAcc: 0,
        done: false,
    };
}

/** 玩家是否在预警形状内。 */
export function inside (tg: Telegraph, px: number, py: number, pr: number): boolean {
    const dx = px - tg.x;
    const dy = py - tg.y;
    if (tg.shape === 'circle') {
        const rr = tg.r + pr * 0.5;
        return dx * dx + dy * dy <= rr * rr;
    }
    if (tg.shape === 'bar') {
        const c = Math.cos(tg.ang);
        const s = Math.sin(tg.ang);
        const along = dx * c + dy * s;
        const perp = Math.abs(-dx * s + dy * c);
        return along >= -pr && along <= tg.len + pr && perp <= tg.width / 2 + pr * 0.5;
    }
    // arc
    const d2 = dx * dx + dy * dy;
    const rr = tg.r + pr * 0.5;
    if (d2 > rr * rr) return false;
    if (d2 < 1) return true;
    const a = Math.atan2(dy, dx);
    let diff = a - tg.ang;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    return Math.abs(diff) <= tg.arc;
}

export class TelegraphSystem implements System {
    readonly name = 'telegraph';

    update (world: World, dt: number): void {
        const list = world.telegraphs;
        if (list.length === 0) return;
        const p = world.player;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const tg = list[i];
            if (!tg.fired) {
                tg.t += dt;
                if (tg.follow && tg.owner.alive) {
                    tg.x = tg.owner.x;
                    tg.y = tg.owner.y;
                }
                if (tg.t >= tg.warn) this.fire(world, tg);
            } else {
                tg.life -= dt;
                tg.tickAcc += dt;
                if (tg.pullForce > 0 && p && p.alive) {
                    const dx = tg.x - p.x;
                    const dy = tg.y - p.y;
                    const d = Math.sqrt(dx * dx + dy * dy);
                    if (d > 8) world.push(p, (dx / d) * tg.pullForce * dt, (dy / d) * tg.pullForce * dt);
                }
                if (tg.zoneDps > 0 && tg.tickAcc >= ZONE_TICK) {
                    tg.tickAcc -= ZONE_TICK;
                    if (p && p.alive) {
                        const inShape = inside(tg, p.x, p.y, p.radius);
                        if (tg.safe ? !inShape : inShape) {
                            world.damage.resolve(world, null, tg.owner, p, tg.zoneDps * ZONE_TICK, undefined, undefined, 'zone');
                        }
                    }
                }
                if (tg.life <= 0) tg.done = true;
            }
            if (!tg.done) list[w++] = tg;
        }
        list.length = w;
    }

    /** 预警走完：按形状结算一次伤害，或转成持续区域 / 冲撞。 */
    private fire (world: World, tg: Telegraph): void {
        tg.fired = true;
        const p = world.player;
        if (tg.zoneLife > 0) {
            tg.life = tg.zoneLife;
            tg.tickAcc = 0;
            if (tg.dmg > 0 && p && p.alive && inside(tg, p.x, p.y, p.radius)) {
                world.damage.resolve(world, null, tg.owner, p, tg.dmg, undefined, undefined, 'telegraph');
            }
            world.events.emit('TelegraphFired', { id: tg.id, shape: tg.shape, x: tg.x, y: tg.y, zone: true });
            return;
        }
        if (tg.dmg > 0 && p && p.alive && inside(tg, p.x, p.y, p.radius)) {
            world.damage.resolve(world, null, tg.owner, p, tg.dmg, undefined, undefined, 'telegraph');
        }
        if (tg.dash) {
            const o = tg.owner;
            if (o.alive && o.dashLeft <= 0) {
                o.dashLeft = tg.len;
                o.dashVx = Math.cos(tg.ang) * tg.dashSpeed;
                o.dashVy = Math.sin(tg.ang) * tg.dashSpeed;
                o.dashDmg = tg.dmg;
                o.dashHit = false;
                o.dashStun = tg.dashStun;
            }
        }
        tg.done = true;
        world.events.emit('TelegraphFired', { id: tg.id, shape: tg.shape, x: tg.x, y: tg.y, zone: false });
    }
}
