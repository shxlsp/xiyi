// 敌人：刷新 + AI（工作流 B4 索敌的前置 / 4.11）。
//
// 两种行为（表里 behavior 字段）：
//   chase  —— 直线追击 + 分离力 + 接触伤害
//   ranged —— 保持距离（range×0.75），冷却好了朝玩家开一枪
// 攻击必须先走 TelegraphSystem 是 P0 的硬约束；接触伤害没有预警（等价于「碰到就掉血」），
// 招式类攻击（冲锋 / 弹幕 / Boss 招式）在 TelegraphSystem（B8）接入后统一注册预警。
import type { CoreRow, EnemyRow, PlayerRow } from '../../../data/tables';
import { Entity, playAction, setBaseAction } from '../Entity';
import type { System } from '../System';
import type { World } from '../World';

/** 复用数组，避免每步分配 */
const pool: Entity[] = [];

export class EnemySystem implements System {
    readonly name = 'enemy';

    update (world: World, dt: number): void {
        this.spawn(world, dt);
        this.chase(world, dt);
        this.separate(world);
        this.contact(world);
    }

    /** 按 run.spawn 的节奏刷怪：到点刷一批，不超过同屏上限。 */
    private spawn (world: World, dt: number): void {
        // 潮主在场时不再按节奏刷小兵（潮主自己会召唤）
        if (world.boss && world.boss.alive) return;
        if (world.run.boss && world.time >= world.run.duration) return;
        const sp = world.run.spawn;
        world.spawnTimer -= dt;
        if (world.spawnTimer > 0) return;
        world.spawnTimer += sp.interval;

        const alive = world.countAlive('enemy');
        let n = sp.batch;
        if (alive + n > sp.maxAlive) n = sp.maxAlive - alive;
        for (let i = 0; i < n; i++) {
            const pick = world.rng.weighted(world.run.enemies);
            world.spawnEnemy(pick.id);
        }
    }

    /** 追击 / 保持距离 + 远程射击。数值全部读实体（已含层系数）。 */
    private chase (world: World, dt: number): void {
        const p = world.player;
        if (!p) return;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive) continue;
            // 招式前摇 / 冲撞中 / 不移动：AI 交给 BossSystem
            if (e.busyT > 0 || e.dashLeft > 0 || e.stationary) {
                e.vx = 0;
                e.vy = 0;
                if (e.busyT <= 0 && e.dashLeft <= 0) setBaseAction(e, 'idle');
                continue;
            }
            // 冻结 / 眩晕：不动、不攻击、不转向（破绽窗口由 world.isExposed 给出）
            if (e.freezeTime > 0 || e.stunTime > 0) {
                e.vx = 0;
                e.vy = 0;
                setBaseAction(e, 'idle');
                continue;
            }
            const dx = p.x - e.x;
            const dy = p.y - e.y;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d > 0.001) {
                e.facingX = dx / d;
                e.facingY = dy / d;
                if (dx > 0.01) e.flip = 1;
                else if (dx < -0.01) e.flip = -1;
            }
            if (e.cooldown > 0) e.cooldown -= dt;
            // 减速：移速按 slowPct 打折
            const speed = e.moveSpeed * (1 - (e.slowPct > 0 ? e.slowPct : 0));

            // 保持距离（潮祭司 / 鲸骨祭司）：不进身，招式由 BossSystem 放
            if (e.keepRange > 0) {
                const keep = e.keepRange * 0.8;
                let dir = 0;
                if (d > e.keepRange) dir = 1;
                else if (d < keep) dir = -1;
                e.vx = e.facingX * speed * dir;
                e.vy = e.facingY * speed * dir;
                e.x += e.vx * dt;
                e.y += e.vy * dt;
                setBaseAction(e, dir !== 0 ? 'move' : 'idle');
                continue;
            }
            if (e.behavior === 'ranged') {
                const keep = e.range * 0.8;
                let dir = 0;
                if (d > e.range) dir = 1;
                else if (d < keep) dir = -1;
                e.vx = e.facingX * speed * dir;
                e.vy = e.facingY * speed * dir;
                e.x += e.vx * dt;
                e.y += e.vy * dt;
                setBaseAction(e, dir !== 0 ? 'move' : 'idle');
                if (e.cooldown <= 0 && d <= e.range) {
                    const row = world.cfg.get<EnemyRow>('enemy', e.refId);
                    if (row.bulletId) {
                        e.cooldown = e.contactCooldown;
                        playAction(e, 'attack', e.attackActionTime);
                        world.spawnBullet(row.bulletId, e, Math.atan2(dy, dx), 1);
                    }
                }
                continue;
            }

            e.vx = e.facingX * speed;
            e.vy = e.facingY * speed;
            e.x += e.vx * dt;
            e.y += e.vy * dt;
            setBaseAction(e, 'move');
        }
    }

    /** 分离力：互相重叠的敌人推开（方案 4.11：24px 内互推，权重 0.3）。 */
    private separate (world: World): void {
        const core = world.cfg.get<CoreRow>('core', 'core');
        const rr = core.separationRadius;
        if (rr <= 0) return;
        pool.length = 0;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind === 'enemy' && e.alive) pool.push(e);
        }
        for (let i = 0; i < pool.length; i++) {
            const a = pool[i];
            for (let j = i + 1; j < pool.length; j++) {
                const b = pool[j];
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const d2 = dx * dx + dy * dy;
                if (d2 >= rr * rr || d2 < 0.0001) continue;
                const d = Math.sqrt(d2);
                const corr = (rr - d) * core.separationWeight * 0.5;
                const nx = dx / d;
                const ny = dy / d;
                a.x -= nx * corr;
                a.y -= ny * corr;
                b.x += nx * corr;
                b.y += ny * corr;
            }
        }
    }

    /** 接触伤害：贴上玩家且冷却好了就打一下。 */
    private contact (world: World): void {
        const p = world.player;
        if (!p || !p.alive) return;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive || e.cooldown > 0) continue;
            if (e.freezeTime > 0 || e.stunTime > 0 || e.busyT > 0 || e.dashLeft > 0) continue;
            const dx = p.x - e.x;
            const dy = p.y - e.y;
            const touch = e.radius + p.radius;
            if (dx * dx + dy * dy > touch * touch) continue;
            e.cooldown = e.contactCooldown;
            if (p.hurtLock > 0) continue;
            playAction(e, 'attack', e.attackActionTime);
            const pr = world.cfg.get<PlayerRow>('player', p.refId);
            p.hurtLock = pr.hurtCooldown;
            world.damage.resolve(world, null, e, p, e.atk);
        }
    }
}
