// 翼能系统（GDD 4.6，参数 14.8.6）：移动充能、受击振羽、满格增益。
//
// 充能：累计移动 chargeNeed 秒 +1 格，静止按 idleRate 速率，受击后 hitLock 秒不充能；
// 溯光【顺风】退潮充能 +30%，被动「潮汐律动」wingChargePct 叠加。
// 振羽：受击时有格且冷却好 → 自动消耗 1 格，本次伤害 −60%、击退并伤害
// knockRadius 内敌人、自身 invulnTime 秒无敌（DamageSystem 在护盾前调用 tryBlock）。
// 角色差异（GDD 4.6.2）：溯光 6 支羽镖 / 沉潮击退×2+减速 / 衔霜冻结 /
// 拾骨召唤鸦灵 / 北冥吞噬低血小兵回血。
import { CoreRow, EnemyRow, PlayerRow, WingConfig } from '../../../data/tables';
import { Entity } from '../Entity';
import type { System } from '../System';
import type { World } from '../World';

export class WingSystem implements System {
    readonly name = 'wing';

    /** 当前格数 */
    cells = 0;
    /** 当前格充能进度（秒，满 chargeNeed 进一格） */
    charge = 0;
    /** 振羽冷却剩余（秒） */
    cooldown = 0;
    /** 受击锁剩余（秒，期间不充能） */
    hitLock = 0;

    // 埋点（开发计划 4.9）
    fullTime = 0;
    flaps = 0;
    charged = 0;
    emptyHits = 0;

    private readonly cfg: WingConfig;

    constructor (world: World) {
        this.cfg = world.cfg.get<CoreRow>('core', 'core').wing;
    }

    /** 格上限：角色基础（player.wingCells）+ 被动「丰羽」，硬上限封顶。 */
    maxCells (world: World): number {
        const p = world.player;
        const base = world.cfg.get<PlayerRow>('player', world.playerId).wingCells;
        const extra = p ? p.wingMax : 0;
        return Math.min(this.cfg.hardMax, base + extra);
    }

    isFull (world: World): boolean {
        return this.cells >= this.maxCells(world);
    }

    /** 充能进度 0~1（HUD 充能环用）。 */
    chargeRatio (): number {
        return Math.min(1, this.charge / this.cfg.chargeNeed);
    }

    /** 满格移速倍率（GDD 4.6.1：+10%；溯光【顺风】额外 +fullSpeedPct）。 */
    speedMult (world: World): number {
        if (!this.isFull(world)) return 1;
        const trait = world.cfg.get<PlayerRow>('player', world.playerId).trait;
        const extra = trait && trait.fullSpeedPct ? trait.fullSpeedPct : 0;
        return 1 + this.cfg.fullSpeedPct + extra;
    }

    update (world: World, dt: number): void {
        const p = world.player;
        if (!p || !p.alive) return;
        if (this.cooldown > 0) this.cooldown -= dt;
        if (this.hitLock > 0) this.hitLock -= dt;
        if (p.invulnT > 0) p.invulnT -= dt;

        const max = this.maxCells(world);
        if (this.cells > max) this.cells = max;
        if (this.cells >= max) {
            this.fullTime += dt;
            this.charge = 0;
            return;
        }
        if (this.hitLock > 0) return;

        const mx = world.input.moveX;
        const my = world.input.moveY;
        const moving = mx * mx + my * my > 0.0001;
        let rate = moving ? 1 : this.cfg.idleRate;
        rate *= 1 + world.skills.wingChargePct;
        const trait = world.cfg.get<PlayerRow>('player', p.refId).trait;
        if (trait && trait.wingChargeLowTidePct && world.tide.state === 'low') {
            rate *= 1 + trait.wingChargeLowTidePct;
        }
        this.charge += dt * rate;
        if (this.charge >= this.cfg.chargeNeed) {
            this.charge -= this.cfg.chargeNeed;
            this.cells++;
            this.charged++;
            world.events.emit('WingCharged', { cells: this.cells, maxCells: max });
        }
    }

    /** 玩家实际受伤后调用：进入充能锁。 */
    onHurt (): void {
        this.hitLock = Math.max(this.hitLock, this.cfg.hitLock);
    }

    /**
     * 受击振羽判定（DamageSystem 调用，护盾吸收之前）。
     * 触发则消耗 1 格并返回减伤后的伤害；未触发原样返回。
     */
    tryBlock (world: World, p: Entity, amount: number): number {
        if (amount <= 0) return amount;
        if (this.cells <= 0 || this.cooldown > 0) {
            if (this.cells <= 0) this.emptyHits++;
            return amount;
        }
        this.cells--;
        this.cooldown = this.cfg.cooldown;
        this.flaps++;
        p.invulnT = Math.max(p.invulnT, this.cfg.invulnTime);
        p.hurtLock = Math.max(p.hurtLock, this.cfg.invulnTime);
        this.flapEffect(world, p);
        world.events.emit('WingFlap', { x: p.x, y: p.y, cellsLeft: this.cells });
        return Math.max(1, Math.round(amount * (1 - this.cfg.damageReduce)));
    }

    /** 振羽范围效果 + 角色差异（GDD 4.6.2）。 */
    private flapEffect (world: World, p: Entity): void {
        const cfg = this.cfg;
        const id = p.refId;
        const radius = cfg.knockRadius;
        const knockDist = id === 'chenchao' ? 220 : 110; // 沉潮击退 ×2
        const list = world.entities;
        let devoured = 0;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind !== 'enemy' || !e.alive) continue;
            const dx = e.x - p.x;
            const dy = e.y - p.y;
            const d2 = dx * dx + dy * dy;
            if (d2 > radius * radius) continue;
            const d = Math.sqrt(d2) || 1;
            // 北冥【吞噬】：25% 血以下小兵直接吞掉，每只回 3% 最大生命
            if (id === 'beiming' && e.hp <= e.maxHp * 0.25) {
                const row = world.cfg.get<EnemyRow>('enemy', e.refId);
                if (row.tier === 'minion') {
                    devoured++;
                    world.damage.resolve(world, p, p, e, e.hp + e.maxHp, dx, dy, 'wing');
                    continue;
                }
            }
            world.push(e, (dx / d) * knockDist, (dy / d) * knockDist);
            if (id === 'chenchao') world.status.slow(e, 0.4, 2);
            if (id === 'xianshuang') world.status.freeze(e, 1.2, 0);
            world.damage.resolve(world, p, p, e, p.atk * cfg.knockDmgMult, dx, dy, 'wing');
        }
        if (devoured > 0) {
            world.healPlayer(Math.round(p.maxHp * 0.03 * devoured), 'devour');
        }
        // 溯光：6 支羽镖向四周（各 0.6×ATK）
        if (id === 'suguang') {
            for (let i = 0; i < 6; i++) {
                world.spawnBullet('feather_dart', p, (i / 6) * Math.PI * 2, 0.6);
            }
        }
        // 拾骨：召唤鸦灵 8s（复用召唤物通道）
        if (id === 'shigu') {
            world.summons.push({
                id: world.nextFxId(),
                kind: 'crow',
                skin: 'summon:yalin',
                x: p.x,
                y: p.y,
                px: p.x,
                py: p.y,
                angle: 0,
                life: 8,
                interval: 1,
                cd: 0,
                dmg: 0.8,
                crit: false,
                targetId: 0,
                skillId: 'wingFlap',
                persist: 8,
                hitCd: 0,
            });
        }
    }
}
