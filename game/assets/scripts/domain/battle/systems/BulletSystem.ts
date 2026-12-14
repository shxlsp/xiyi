// 子弹（工作流 B5）：直线飞行 + 圆碰撞 + 穿透，追踪 / 溅射 / 击退 / 敌方弹按实体字段分支。
//
// 运动形态仍只有「直线 + 追踪转向」两种；分裂 / 弹射留给技能系统（4.10）做成 ProjectileEffect 参数。
// 碰撞走 SpatialIndex.queryCircle（先算距离平方，提前退出）。
import type { PlayerRow } from '../../../data/tables';
import type { Entity } from '../Entity';
import type { System } from '../System';
import type { World } from '../World';

const hits: Entity[] = [];
const splashHits: Entity[] = [];

export class BulletSystem implements System {
    readonly name = 'bullet';

    update (world: World, dt: number): void {
        const p = world.player;
        const list = world.entities;
        // 敌人刚被 AI 推过位置，查询前重建一次索引
        world.spatial.rebuild(world);

        for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (b.kind !== 'bullet' || b.gone) continue;

            b.life -= dt;
            if (b.life <= 0) {
                // 子弹不播死亡表现，直接摘掉
                b.alive = false;
                b.gone = true;
                continue;
            }

            if (b.homing > 0 && !b.hostile) this.steer(world, b, dt);

            b.x += b.vx * dt;
            b.y += b.vy * dt;

            // 骨墙 / 地图障碍物挡玩家子弹（GDD 7.4；敌方弹幕不挡，祭司自己的墙不挡自己的箭）
            if (!b.hostile && ((world.walls.length > 0 && world.pointInWall(b.x, b.y, b.radius))
                || (world.obstacles.length > 0 && world.pointInObstacle(b.x, b.y, b.radius)))) {
                b.alive = false;
                b.gone = true;
                continue;
            }

            if (b.hostile) {
                this.hitPlayer(world, b, p);
                continue;
            }
            if (!p) continue;

            world.spatial.queryCircle(b.x, b.y, b.radius, hits);
            for (let h = 0; h < hits.length; h++) {
                const e = hits[h];
                if (!e.alive) continue;
                if (b.hitIds.indexOf(e.id) >= 0) continue;
                b.hitIds.push(e.id);
                world.stats.hits++;
                world.damage.resolve(world, p, b, e, p.atk * b.mult, undefined, undefined, b.refId);
                if (e.alive && b.frostMark) this.applyFrost(world, p, e);
                if (b.featherChance > 0 && world.rng.chance(b.featherChance)) {
                    world.dropPickup('feather', e.x, e.y);
                }

                if (b.knockback > 0 && e.alive) {
                    const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
                    if (sp > 0) world.push(e, (b.vx / sp) * b.knockback, (b.vy / sp) * b.knockback);
                }
                if (b.splashRadius > 0) this.splash(world, b, p, e);

                // 分裂（分羽箭）：母弹命中后炸成小箭并消失
                if (b.splitCount > 0) {
                    this.split(world, p, b, e);
                    b.alive = false;
                    b.gone = true;
                    break;
                }

                // 弹射（弹潮弹）：转向下一个目标继续飞，伤害按 decay 衰减
                if (b.bounceLeft > 0) {
                    const next = this.bounceTarget(world, b);
                    if (next) {
                        b.bounceLeft--;
                        b.mult *= 1 - b.bounceDecay;
                        b.life = Math.max(b.life, 1.2);
                        const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
                        const a = Math.atan2(next.y - b.y, next.x - b.x);
                        b.vx = Math.cos(a) * sp;
                        b.vy = Math.sin(a) * sp;
                        b.facingX = Math.cos(a);
                        b.facingY = Math.sin(a);
                        continue;
                    }
                    b.alive = false;
                    b.gone = true;
                    break;
                }

                if (b.pierce > 0) {
                    b.pierce--;
                } else {
                    b.alive = false;
                    b.gone = true;
                    break;
                }
            }
        }
    }

    /** 分裂：母弹命中点向扇形（±60°）打出 splitCount 支小箭。 */
    private split (world: World, p: Entity, b: Entity, hit: Entity): void {
        const n = b.splitCount;
        const base = Math.atan2(b.vy, b.vx);
        const fan = Math.PI / 3;
        for (let i = 0; i < n; i++) {
            const a = n > 1 ? base + (i / (n - 1) - 0.5) * fan * 2 : base;
            const s = world.spawnBullet(b.refId, p, a, b.mult * b.splitMult, undefined, { x: b.x, y: b.y });
            s.pierce = b.splitPierce;
            s.noCrit = !b.splitCrit;
            s.life = Math.min(s.life, 0.9);
            // 母弹已经打过这个目标，小箭不重复结算
            s.hitIds = [hit.id];
        }
        world.events.emit('Splash', { x: b.x, y: b.y, radius: 40 });
    }

    /** 弹射目标：260px 内最近的、还没被这颗子弹打过的敌人。 */
    private bounceTarget (world: World, b: Entity): Entity | null {
        world.spatial.queryCircle(b.x, b.y, 260, splashHits);
        let best: Entity | null = null;
        let bestD = 1e12;
        for (let i = 0; i < splashHits.length; i++) {
            const e = splashHits[i];
            if (!e.alive) continue;
            if (b.hitIds.indexOf(e.id) >= 0) continue;
            const dx = e.x - b.x;
            const dy = e.y - b.y;
            const d = dx * dx + dy * dy;
            if (d < bestD) {
                bestD = d;
                best = e;
            }
        }
        return best;
    }

    /** 追踪：朝 260px 内最近的敌人转向，每步最多转 homing×dt 弧度。 */
    private steer (world: World, b: Entity, dt: number): void {
        const t = world.spatial.nearest(b.x, b.y, 260);
        if (!t) return;
        const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
        if (sp <= 0) return;
        const cur = Math.atan2(b.vy, b.vx);
        let diff = Math.atan2(t.y - b.y, t.x - b.x) - cur;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        const max = b.homing * dt;
        const turn = diff > max ? max : (diff < -max ? -max : diff);
        const a = cur + turn;
        b.vx = Math.cos(a) * sp;
        b.vy = Math.sin(a) * sp;
        b.facingX = Math.cos(a);
        b.facingY = Math.sin(a);
    }

    /** 溅射：主目标之外、溅射半径内的敌人吃 splashMult 倍。 */
    private splash (world: World, b: Entity, p: Entity, primary: Entity): void {
        world.spatial.queryCircle(b.x, b.y, b.splashRadius, splashHits);
        for (let i = 0; i < splashHits.length; i++) {
            const s = splashHits[i];
            if (s === primary || !s.alive) continue;
            world.damage.resolve(world, p, b, s, p.atk * b.mult * b.splashMult, undefined, undefined, b.refId);
        }
        world.events.emit('Splash', { x: b.x, y: b.y, radius: b.splashRadius });
    }

    /**
     * 衔霜霜印：命中叠 1 层（dur 秒），叠满引爆范围伤害并冻结（GDD 5.4）。
     * 引爆冻结时长吃【凝霜】水中 +freezeWetPct（与凝潮技能同口径）。
     */
    private applyFrost (world: World, p: Entity, e: Entity): void {
        const trait = world.cfg.get<PlayerRow>('player', p.refId).trait;
        if (!trait || !trait.frost) return;
        const f = trait.frost;
        e.frostStacks++;
        e.frostTime = f.dur;
        if (e.frostStacks < f.stacks) return;
        e.frostStacks = 0;
        e.frostTime = 0;
        world.spatial.queryCircle(e.x, e.y, f.radius, splashHits);
        for (let i = 0; i < splashHits.length; i++) {
            const t = splashHits[i];
            if (!t.alive) continue;
            world.stats.hits++;
            world.damage.resolve(world, p, p, t, p.atk * f.dmgMult, t.x - e.x, t.y - e.y, 'frost');
            if (t.alive) {
                const wetBonus = trait.freezeWetPct && world.tide.isWet(t) ? 1 + trait.freezeWetPct : 1;
                world.status.freeze(t, f.freezeTime * wetBonus, 0);
            }
        }
        world.events.emit('Splash', { x: e.x, y: e.y, radius: f.radius });
    }

    /** 敌方弹：只碰玩家，命中即消失。 */
    private hitPlayer (world: World, b: Entity, p: Entity | null): void {
        if (!p || !p.alive) return;
        const dx = p.x - b.x;
        const dy = p.y - b.y;
        const rr = b.radius + p.radius;
        if (dx * dx + dy * dy > rr * rr) return;
        world.damage.resolve(world, null, b, p, b.atk * b.mult, undefined, undefined, 'bullet');
        b.alive = false;
        b.gone = true;
    }
}
