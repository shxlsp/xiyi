// 潮汐系统（GDD 4.5）：潮位状态机 + 水域判定 + TideModifiers 修正器。
//
// 循环：退潮 → 平潮 → 涨潮 → 平潮 → …（周期按层配置 run.tideCycle，
// 浅滩 84s / 雾礁 72s / 归墟裂谷 60s，GDD 4.5.1）。切换前 warnTime 秒发 TideWarn。
// 水域 = 低洼椭圆（run.basins，几何抄自 art/manifest.json 的 mask）且处于涨潮；
// 掀潮（tideField）期间全场皆水域。修正幅度全部来自 core.tide 配置表，
// schema 已校验单项 ≤ ±30%（GDD 4.5.5）。潮汐不造成伤害。
import { BasinRow, CoreRow, TideConfig } from '../../data/tables';
import { Entity } from './Entity';
import type { World } from './World';

export type TideState = 'low' | 'mid' | 'high';

export class TideSystem {
    readonly name = 'tide';

    /** 当前潮位 */
    state: TideState = 'low';
    /** 当前状态已持续（秒） */
    tInState = 0;
    /** 水位 0~1（涨潮=1，其余=0，transitionTime 秒平滑；view 画水面透明度用） */
    waterLevel = 0;
    /** 强制改潮位剩余（秒，召雾 / 掀潮）；>0 时自然循环暂停 */
    forcedLeft = 0;
    /** 强制期间是否全场水域（掀潮） */
    fullField = false;
    /** 强制改潮位冷却剩余（秒，GDD 4.5.5 下限 25s） */
    forceCdLeft = 0;

    // 埋点（GDD 4.5.5 验证三态胜率 / 死亡分布）
    timeLow = 0;
    timeMid = 0;
    timeHigh = 0;
    playerWetTime = 0;
    forcedCount = 0;

    private warned = false;
    private midNext: TideState = 'high';
    private readonly cfg: TideConfig;
    private readonly cycle: { low: number; mid: number; high: number };
    private readonly basins: BasinRow[];

    constructor (world: World) {
        const core = world.cfg.get<CoreRow>('core', 'core');
        this.cfg = core.tide;
        this.cycle = world.run.tideCycle;
        this.basins = TideSystem.tileBasins(world.run.basins, core.world);
    }

    /**
     * 低洼椭圆随底图镜像平铺（大世界）：中心块几何来自 run.basins（抄自 mask），
     * 相邻块镜像复制，与 view 层底图/遮罩的镜像平铺严格同变换，水域判定与画面一致。
     * 判定仍是逐椭圆 O(1)（每层 ≤4 个 × 9 块 = 36 个，先粗筛再算旋转）。
     */
    static tileBasins (base: BasinRow[], wcfg: { tileW: number; tileH: number; tilesX: number; tilesY: number }): BasinRow[] {
        const out: BasinRow[] = [];
        const hx = Math.floor(wcfg.tilesX / 2);
        const hy = Math.floor(wcfg.tilesY / 2);
        for (let i = -hx; i <= hx; i++) {
            for (let j = -hy; j <= hy; j++) {
                const mx = Math.abs(i) % 2 === 1;
                const my = Math.abs(j) % 2 === 1;
                for (let k = 0; k < base.length; k++) {
                    const b = base[k];
                    out.push({
                        cx: i * wcfg.tileW + (mx ? -b.cx : b.cx),
                        cy: j * wcfg.tileH + (my ? -b.cy : b.cy),
                        rx: b.rx,
                        ry: b.ry,
                        rot: (mx !== my) ? -b.rot : b.rot,
                    });
                }
            }
        }
        return out;
    }

    /** 当前状态总时长（强制期间 = 已持续 + 强制剩余）。 */
    stateDur (): number {
        if (this.forcedLeft > 0) return this.tInState + this.forcedLeft;
        return this.cycle[this.state];
    }

    /** 距下一次切换（秒）。 */
    timeToNext (): number {
        if (this.forcedLeft > 0) return this.forcedLeft;
        return Math.max(0, this.cycle[this.state] - this.tInState);
    }

    /** 下一个状态（循环 low→mid→high→mid；强制结束回 mid）。 */
    nextState (): TideState {
        if (this.forcedLeft > 0) return 'mid';
        if (this.state === 'low') return 'mid';
        if (this.state === 'high') return 'mid';
        return this.midNext;
    }

    update (world: World, dt: number): void {
        if (this.forceCdLeft > 0) this.forceCdLeft -= dt;
        this.tInState += dt;
        if (this.state === 'low') this.timeLow += dt;
        else if (this.state === 'mid') this.timeMid += dt;
        else this.timeHigh += dt;

        // 水位平滑（涨潮注水 / 其余退水，GDD 4.5.2 的 3s 动画）
        const target = this.state === 'high' ? 1 : 0;
        const step = dt / Math.max(0.01, this.cfg.transitionTime);
        if (this.waterLevel < target) this.waterLevel = Math.min(target, this.waterLevel + step);
        else if (this.waterLevel > target) this.waterLevel = Math.max(target, this.waterLevel - step);

        // 预警：切换前 warnTime 秒发一次（view 潮位条闪烁 + 海浪声）
        if (!this.warned && this.timeToNext() <= this.cfg.warnTime) {
            this.warned = true;
            world.events.emit('TideWarn', { from: this.state, to: this.nextState(), warnTime: this.cfg.warnTime });
        }

        if (this.forcedLeft > 0) {
            this.forcedLeft -= dt;
            if (this.forcedLeft <= 0) {
                this.forcedLeft = 0;
                this.fullField = false;
                this.switchTo(world, 'mid', false);
            }
        } else if (this.tInState >= this.cycle[this.state]) {
            this.switchTo(world, this.nextState(), false);
        }

        // 涨潮水中潮生怪回血（GDD 4.5.2）；玩家水中时长埋点
        if (this.state === 'high') {
            const regen = this.cfg.enemyRegenHighWet;
            if (regen > 0) {
                const list = world.entities;
                for (let i = 0; i < list.length; i++) {
                    const e = list[i];
                    if (e.kind !== 'enemy' || !e.alive || e.hp >= e.maxHp) continue;
                    if (this.isInWater(e.x, e.y)) {
                        e.hp = Math.min(e.maxHp, e.hp + e.maxHp * regen * dt);
                    }
                }
            }
            const p = world.player;
            if (p && p.alive && this.isInWater(p.x, p.y)) this.playerWetTime += dt;
        }
    }

    private switchTo (world: World, to: TideState, forced: boolean): void {
        const from = this.state;
        this.state = to;
        this.tInState = 0;
        this.warned = false;
        if (to === 'mid') this.midNext = from === 'low' ? 'high' : 'low';
        world.events.emit('TideChanged', { from, to, forced, fullField: this.fullField });
    }

    /**
     * 潮主强制改潮位（召雾：强制涨潮 dur 秒；掀潮：全场水域 dur 秒）。
     * 冷却未好返回 false（招式不进冷却，由 BossSystem 处理）。
     */
    force (world: World, state: TideState, dur: number, fullField: boolean): boolean {
        if (this.forceCdLeft > 0) return false;
        this.forceCdLeft = this.cfg.forceCooldown;
        this.forcedLeft = dur;
        this.fullField = fullField;
        this.forcedCount++;
        this.switchTo(world, state, true);
        return true;
    }

    /** 点是否在水域（涨潮 + 低洼椭圆内；掀潮全场）。点-椭圆判定 O(1)（开发计划 4.8）。 */
    isInWater (x: number, y: number): boolean {
        if (this.state !== 'high') return false;
        if (this.fullField) return true;
        for (let i = 0; i < this.basins.length; i++) {
            const b = this.basins[i];
            const dx = x - b.cx;
            const dy = y - b.cy;
            const reach = b.rx > b.ry ? b.rx : b.ry;
            if (dx > reach || dx < -reach || dy > reach || dy < -reach) continue;
            const cos = Math.cos(-b.rot);
            const sin = Math.sin(-b.rot);
            const lx = dx * cos - dy * sin;
            const ly = dx * sin + dy * cos;
            const v = (lx * lx) / (b.rx * b.rx) + (ly * ly) / (b.ry * b.ry);
            if (v <= 1) return true;
        }
        return false;
    }

    isWet (e: Entity): boolean {
        return this.isInWater(e.x, e.y);
    }

    // ───────── TideModifiers（修正器表，开发计划 4.8；削弱为纯视觉只需配置置 0） ─────────

    /** 玩家移速倍率：退潮全场 +10%，涨潮水中 −20%。 */
    playerSpeedMult (p: Entity): number {
        if (this.state === 'low') return 1 + this.cfg.playerSpeedLow;
        if (this.state === 'high' && this.isWet(p)) return 1 + this.cfg.playerSpeedHighWet;
        return 1;
    }

    /** 潮生怪移速倍率：退潮脱水 −10%，涨潮水中 +20%。 */
    enemySpeedMult (e: Entity): number {
        if (this.state === 'low') return 1 + this.cfg.enemySpeedLow;
        if (this.state === 'high' && this.isWet(e)) return 1 + this.cfg.enemySpeedHighWet;
        return 1;
    }

    /** 潮系技能伤害倍率（涨潮 +30%）。 */
    tideSkillDmgMult (): number {
        return this.state === 'high' ? 1 + this.cfg.tideSkillDmgHigh : 1;
    }

    /** 水域/潮系技能范围倍率（退潮 −20%，涨潮 +20%）。 */
    tideSkillRangeMult (): number {
        if (this.state === 'low') return 1 + this.cfg.tideSkillRangeLow;
        if (this.state === 'high') return 1 + this.cfg.tideSkillRangeHigh;
        return 1;
    }

    /** 「潮池」范围倍率（通用潮系范围 + 涨潮额外 +50%，GDD 4.5.4）。 */
    poolRangeMult (): number {
        const extra = this.state === 'high' ? this.cfg.poolRangeHigh : 0;
        return this.tideSkillRangeMult() + extra;
    }

    /** 雷系技能对水中敌人的伤害倍率（+20%，GDD 4.5.2）。 */
    thunderWetMult (target: Entity): number {
        return this.isWet(target) ? 1 + this.cfg.thunderWetBonus : 1;
    }

    /** 「涨落潮涌」冷却倍率（涨潮减半，GDD 4.5.4）。 */
    surgeCdMult (): number {
        return this.state === 'high' ? this.cfg.surgeCdMultHigh : 1;
    }
}
