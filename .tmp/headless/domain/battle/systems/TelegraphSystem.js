"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TelegraphSystem = void 0;
exports.makeTelegraph = makeTelegraph;
exports.inside = inside;
/** 区域跳伤间隔（秒） */
const ZONE_TICK = 0.5;
function makeTelegraph(id, owner, shape, warn, dmg) {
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
function inside(tg, px, py, pr) {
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
    if (d2 > rr * rr)
        return false;
    if (d2 < 1)
        return true;
    const a = Math.atan2(dy, dx);
    let diff = a - tg.ang;
    while (diff > Math.PI)
        diff -= Math.PI * 2;
    while (diff < -Math.PI)
        diff += Math.PI * 2;
    return Math.abs(diff) <= tg.arc;
}
class TelegraphSystem {
    constructor() {
        this.name = 'telegraph';
    }
    update(world, dt) {
        const list = world.telegraphs;
        if (list.length === 0)
            return;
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
                if (tg.t >= tg.warn)
                    this.fire(world, tg);
            }
            else {
                tg.life -= dt;
                tg.tickAcc += dt;
                if (tg.pullForce > 0 && p && p.alive) {
                    const dx = tg.x - p.x;
                    const dy = tg.y - p.y;
                    const d = Math.sqrt(dx * dx + dy * dy);
                    if (d > 8)
                        world.push(p, (dx / d) * tg.pullForce * dt, (dy / d) * tg.pullForce * dt);
                }
                if (tg.zoneDps > 0 && tg.tickAcc >= ZONE_TICK) {
                    tg.tickAcc -= ZONE_TICK;
                    if (p && p.alive) {
                        const inShape = inside(tg, p.x, p.y, p.radius);
                        if (tg.safe ? !inShape : inShape) {
                            world.damage.resolve(world, null, tg.owner, p, tg.zoneDps * ZONE_TICK);
                        }
                    }
                }
                if (tg.life <= 0)
                    tg.done = true;
            }
            if (!tg.done)
                list[w++] = tg;
        }
        list.length = w;
    }
    /** 预警走完：按形状结算一次伤害，或转成持续区域 / 冲撞。 */
    fire(world, tg) {
        tg.fired = true;
        const p = world.player;
        if (tg.zoneLife > 0) {
            tg.life = tg.zoneLife;
            tg.tickAcc = 0;
            if (tg.dmg > 0 && p && p.alive && inside(tg, p.x, p.y, p.radius)) {
                world.damage.resolve(world, null, tg.owner, p, tg.dmg);
            }
            world.events.emit('TelegraphFired', { id: tg.id, shape: tg.shape, x: tg.x, y: tg.y, zone: true });
            return;
        }
        if (tg.dmg > 0 && p && p.alive && inside(tg, p.x, p.y, p.radius)) {
            world.damage.resolve(world, null, tg.owner, p, tg.dmg);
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
exports.TelegraphSystem = TelegraphSystem;
