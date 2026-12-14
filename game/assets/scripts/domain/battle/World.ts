// World（工作流 B1）：持有全部实体 + 一组 System，按固定步长推进。
//
// 运行模型（方案 3.5）：
//   acc += dt; while (acc >= STEP) { world.step(STEP); acc -= STEP; }
//   alpha = acc / STEP; view.sync(world, alpha)
// 逻辑 30Hz 与帧率解耦，渲染按 alpha 插值位置；领域层只读输入、只写事件，不碰 cc。
import { ConfigManager } from '../../data/ConfigManager';
import { Random } from '../../core/Random';
import { EventBus } from '../../core/EventBus';
import { BulletRow, CoreRow, DropRow, EnemyRow, LevelRow, PlayerRow, RunRow, SkillRarity, WeaponRow } from '../../data/tables';
import { createEntity, Entity, playAction } from './Entity';
import { BattleEvents } from './Events';
import { SpatialIndex } from './SpatialIndex';
import { DamageSystem } from './DamageSystem';
import { TideSystem } from './TideSystem';
import { WingSystem } from './systems/WingSystem';
import { System } from './System';
import { PlayerSystem } from './systems/PlayerSystem';
import { EnemySystem } from './systems/EnemySystem';
import { StatusSystem } from './systems/StatusSystem';
import { TelegraphSystem } from './systems/TelegraphSystem';
import { BossSystem } from './systems/BossSystem';
import { WeaponSystem } from './systems/WeaponSystem';
import { SkillSystem } from './systems/SkillSystem';
import { BulletSystem } from './systems/BulletSystem';
import { PickupSystem } from './systems/PickupSystem';
import { HealSystem } from './systems/HealSystem';
import { RestSystem } from './systems/RestSystem';
import type { PendingRestChoice } from './systems/RestSystem';
import { TraitSystem } from './systems/TraitSystem';
import { LifecycleSystem } from './systems/LifecycleSystem';
import { RunSkills, SKIP_COINS, paramsOf } from './Skills';
import type { SkillCard } from './Skills';
import type { SkillFx, Summon, Zone } from './systems/SkillSystem';
import type { Telegraph } from './systems/TelegraphSystem';
import type { SkillRow } from '../../data/tables';

export interface InputState {
    moveX: number;
    moveY: number;
}

export interface Arena {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

/** 局外成长（天赋）折算到一局里的加成。领域层只认数字，不认天赋表。 */
export interface RunMods {
    atkAdd?: number;
    maxHpAdd?: number;
    moveSpeedPct?: number;
    critRateAdd?: number;
    armorAdd?: number;
    xpPct?: number;
    coinPct?: number;
}

export interface BattleStats {
    kills: number;
    spawned: number;
    shots: number;
    hits: number;
    pickups: number;
    damageDealt: number;
    damageTaken: number;
    /** 累计回血供给量（含溢出；掉血/回血比标定口径，与第一包基线一致） */
    healTaken: number;
    /** 累计实际回复量（不含溢出） */
    healActual: number;
    xp: number;
    level: number;
    /** 埋点：玩家受击次数（实际掉血 > 0 的结算） */
    hurtCount: number;
    /** 埋点：掉血量按来源（contact / bullet / telegraph / zone / dash） */
    damageBySource: { [source: string]: number };
    /** 埋点：回血量按来源（fish / level / elite / campfire / wingFull / trait / devour） */
    healBySource: { [source: string]: number };
    /** 埋点：水中 / 干地击杀数 */
    killsWet: number;
    killsDry: number;
}

/** 骨墙障碍物（鲸骨祭司招式）：定向矩形，挡移动与玩家子弹（GDD 7.4） */
export interface Wall {
    id: number;
    x: number;
    y: number;
    /** 长轴方向（弧度） */
    ang: number;
    len: number;
    width: number;
    life: number;
    maxLife: number;
}

/** 篝火休息点（休息房的单层竞技场适配）：站进半径内持续回血，总量有预算；
 *  第三包状态机：burning（燃烧回血，火苗强度 ∝ 剩余预算）→ 预算耗尽 out（熄灭）→
 *  CD 结束复燃恢复预算。Sato 试玩要求：不能无限烤，火苗暗淡消失即不能加血。 */
export interface Campfire {
    id: number;
    x: number;
    y: number;
    radius: number;
    /** 剩余可回复总量（HP） */
    budget: number;
    maxBudget: number;
    state: 'burning' | 'out';
    /** 熄灭后剩余冷却（秒），state=out 时递减，到 0 复燃 */
    cdT: number;
    /** 休息三选一是否已触发过（第四包：每堆只触发一次，复燃不重置） */
    restUsed: boolean;
}

/**
 * 地图障碍物（第四包）：沉船残骸 / 珊瑚礁，复用已有 deco 资产（美术零新增）。
 * 圆形阻挡：玩家与敌人移动推开、玩家子弹阻挡（与骨墙同口径）；召唤物飞行不受挡。
 * 散布参数 core.obstacles，按层主题选类型（沉船林多沉船、雾礁多珊瑚）。
 */
export interface Obstacle {
    id: number;
    kind: 'wreck' | 'coral';
    /** 表现层资源键：deco:chenchuanlin_chuanleigu / deco:chenchuanlin_shanhucong */
    skin: string;
    x: number;
    y: number;
    radius: number;
}

/** World 构造选项（第四包）：技能池过滤 + 无尽模式，均可选、缺省旧行为 */
export interface WorldOptions {
    /**
     * 已解锁技能 id 集合（数组或 Set）：initial 池恒可用，gacha 池已解锁才进三选一。
     * 不传 / 传 null = 全进池（无头模拟兼容）。
     */
    unlockedSkillIds?: string[] | Set<string> | null;
    /** 设置页视角缩放覆盖（刷怪环/回收与 view 可见范围一致）；不传用配置 cameraZoom */
    cameraZoom?: number;
    /**
     * 无尽模式：无时长上限、波次递增（core.endless）、周期潮孽/潮主、击杀潮主不结束。
     * runId 决定基础层（敌人池/层系数/精英与潮主来源），建议传 layer5；
     * 解锁条件（通关 layer5）由 meta 侧判断，领域层不管。
     */
    endless?: boolean;
}

/** 无尽模式结算纪录（第四包）：供 meta 持久化，领域层只产出数据 */
export interface EndlessRecord {
    playerId: string;
    runId: string;
    /** 到达的波次（1 起） */
    wave: number;
    /** 存活时长（秒） */
    timeSec: number;
    kills: number;
    level: number;
    coins: number;
    elitesKilled: number;
    bossesKilled: number;
    result: 'defeat' | 'timeout' | null;
}

function clamp (v: number, lo: number, hi: number): number {
    return v < lo ? lo : (v > hi ? hi : v);
}

export class World {
    readonly cfg: ConfigManager;
    readonly rng: Random;
    readonly events = new EventBus<BattleEvents>();
    readonly spatial = new SpatialIndex();
    readonly damage = new DamageSystem();
    readonly status = new StatusSystem();
    /** 局内技能（三选一 / 槽位 / 等级） */
    readonly skills: RunSkills;
    /** 技能系统实例（击杀触发毒藻云时要用它的 spawnCloud） */
    readonly skillSys = new SkillSystem();
    /** 潮汐系统（GDD 4.5）：状态机 + 水域 + 修正器 */
    readonly tide: TideSystem;
    /** 翼能系统（GDD 4.6）：充能 / 振羽 / 满格增益 */
    readonly wing: WingSystem;
    /** 表现层写入的输入（摇杆方向，长度 ≤ 1）。领域层不读屏幕坐标。 */
    readonly input: InputState = { moveX: 0, moveY: 0 };

    entities: Entity[] = [];
    player: Entity | null = null;
    /** 技能生成的地面区域 / 召唤物（SkillSystem 推进） */
    zones: Zone[] = [];
    summons: Summon[] = [];
    /** 表现层特效：fxFrame 每步重建（常驻），fxOnce 一次性（带 life，到期移除） */
    fxFrame: SkillFx[] = [];
    fxOnce: SkillFx[] = [];
    /** 挂起的三选一卡组；非空时世界停住等玩家选 */
    pendingChoice: SkillCard[] | null = null;
    /** 还没发出去的升级次数（一次升多级时排队） */
    pendingLevelUps = 0;
    /** 每组待发三选一的最低稀有度（与 pendingLevelUps 同步排队；null = 普通升级卡） */
    private offerMinRarity: (SkillRarity | null)[] = [];
    /** 当前挂起卡组的最低稀有度（刷新时保留保底） */
    currentOfferMin: SkillRarity | null = null;
    /** 局内潮币（跳过三选一 +15；潮孽 / 潮主掉落；结算时并入） */
    coins = 0;
    /** 预警与持续区域（TelegraphSystem 推进） */
    telegraphs: Telegraph[] = [];
    /** 骨墙障碍物（BossSystem 生成，HealSystem 之外由本类推进寿命） */
    walls: Wall[] = [];
    /** 篝火休息点（HealSystem 推进回血） */
    campfires: Campfire[] = [];
    /** 挂起的休息三选一（第四包）；非空时不再触发其它篝火，选定走 chooseRest */
    pendingRestChoice: PendingRestChoice | null = null;
    /** 地图障碍物（第四包：沉船残骸 / 珊瑚礁，圆形阻挡） */
    obstacles: Obstacle[] = [];
    /** 是否无尽模式（第四包） */
    readonly endless: boolean;
    /** 设置页视角缩放覆盖，0=用配置值 */
    readonly cameraZoom: number;
    /** 无尽当前波次（1 起；非无尽恒 1） */
    endlessWave = 1;
    /** 无尽已击杀潮孽 / 潮主数（纪录用） */
    endlessElitesKilled = 0;
    endlessBossesKilled = 0;
    /** 无尽已刷潮孽 / 潮主的波次（防同波重复刷，BossSystem 读写） */
    endlessEliteWave = 0;
    endlessBossWave = 0;
    /** 无尽潮孽轮换下标（run.elites 循环取） */
    endlessEliteIdx = 0;
    /** 当前潮主（层末才刷） */
    boss: Entity | null = null;
    bossSpawned = false;
    /** 下一个要刷的潮孽在 run.elites 里的下标 */
    eliteIdx = 0;
    /** 共享血量组（分裂克隆体用） */
    readonly hpGroups = new Map<number, { hp: number; maxHp: number; members: Entity[] }>();
    private hpGroupId = 1;
    /** 击杀潮主通关 */
    cleared = false;
    run: RunRow;
    arena: Arena;

    time = 0;
    tick = 0;
    paused = false;
    ended = false;
    result: 'defeat' | 'timeout' | null = null;
    spawnTimer = 0;

    stats: BattleStats = {
        kills: 0,
        spawned: 0,
        shots: 0,
        hits: 0,
        pickups: 0,
        damageDealt: 0,
        damageTaken: 0,
        healTaken: 0,
        healActual: 0,
        xp: 0,
        level: 1,
        hurtCount: 0,
        damageBySource: {},
        healBySource: {},
        killsWet: 0,
        killsDry: 0,
    };

    /** 本局生效的天赋加成 */
    readonly mods: RunMods;
    /** 本局使用的角色行 id */
    readonly playerId: string;

    private systems: System[];
    private nextId = 1;
    private fxId = 100000;
    private delayed: { t: number; fn: () => void }[] = [];

    constructor (cfg: ConfigManager, seed: number, runId = 'layer1', playerId = 'axi', mods: RunMods = {}, options: WorldOptions = {}) {
        this.cfg = cfg;
        this.rng = new Random(seed);
        this.run = cfg.get<RunRow>('run', runId);
        this.playerId = playerId;
        this.mods = mods;
        this.endless = !!options.endless;
        this.cameraZoom = options.cameraZoom && options.cameraZoom > 0 ? options.cameraZoom : 0;
        this.arena = {
            minX: -this.run.arena.w / 2,
            maxX: this.run.arena.w / 2,
            minY: -this.run.arena.h / 2,
            maxY: this.run.arena.h / 2,
        };
        this.skills = new RunSkills(this);
        if (options.unlockedSkillIds !== undefined) this.skills.setUnlocked(options.unlockedSkillIds);
        this.tide = new TideSystem(this);
        this.wing = new WingSystem(this);
        this.systems = [
            this.tide,
            new PlayerSystem(),
            this.wing,
            new TraitSystem(),
            new HealSystem(),
            new RestSystem(),
            new EnemySystem(),
            this.status,
            new BossSystem(),
            new TelegraphSystem(),
            new WeaponSystem(),
            this.skillSys,
            new BulletSystem(),
            new PickupSystem(),
            new LifecycleSystem(),
        ];
        this.spawnPlayer();
        this.placeCampfires();
        this.placeObstacles(seed);
    }

    /** 篝火点位：环绕战场中心均布（角度随层错开），预算按玩家最大生命折算。 */
    private placeCampfires (): void {
        const heal = this.cfg.get<CoreRow>('core', 'core').heal;
        const p = this.player;
        const budget = Math.round((p ? p.maxHp : 100) * heal.campfireBudgetPct);
        for (let i = 0; i < heal.campfireCount; i++) {
            const ang = this.run.index * 0.7 + (i / Math.max(1, heal.campfireCount)) * Math.PI * 2;
            const r = 700;
            this.campfires.push({
                id: this.nextFxId(),
                x: clamp(Math.cos(ang) * r, this.arena.minX + 120, this.arena.maxX - 120),
                y: clamp(Math.sin(ang) * r, this.arena.minY + 120, this.arena.maxY - 120),
                radius: heal.campfireRadius,
                budget,
                maxBudget: budget,
                state: 'burning',
                cdT: 0,
                restUsed: false,
            });
        }
    }

    /**
     * 障碍物散布（第四包）：拒绝采样避开出生点 / 篝火 / 彼此，类型按层主题权重抽。
     * 用独立 Random（seed 派生）不消耗战斗 rng 流——同种子刷怪/技能序列与第三包一致，
     * 矩阵差异只来自障碍物物理本身。
     */
    private placeObstacles (seed: number): void {
        const cfg = this.cfg.get<CoreRow>('core', 'core').obstacles;
        if (!cfg || cfg.count <= 0) return;
        const rng = new Random((seed ^ 0x5eed0b57) | 0);
        const weights = cfg.wreckWeightByLayer;
        const wreckW = weights[Math.min(this.run.index - 1, weights.length - 1)] || 0;
        const a = this.arena;
        for (let i = 0; i < cfg.count; i++) {
            const wreck = rng.next() < wreckW;
            const radius = wreck ? cfg.radiusWreck : cfg.radiusCoral;
            let placed = false;
            for (let tries = 0; tries < 40 && !placed; tries++) {
                const x = rng.range(a.minX + cfg.margin, a.maxX - cfg.margin);
                const y = rng.range(a.minY + cfg.margin, a.maxY - cfg.margin);
                if (x * x + y * y < cfg.minCenterDist * cfg.minCenterDist) continue;
                let ok = true;
                for (let k = 0; k < this.campfires.length; k++) {
                    const dx = x - this.campfires[k].x;
                    const dy = y - this.campfires[k].y;
                    if (dx * dx + dy * dy < cfg.minCampfireDist * cfg.minCampfireDist) { ok = false; break; }
                }
                if (!ok) continue;
                for (let k = 0; k < this.obstacles.length; k++) {
                    const dx = x - this.obstacles[k].x;
                    const dy = y - this.obstacles[k].y;
                    if (dx * dx + dy * dy < cfg.minGap * cfg.minGap) { ok = false; break; }
                }
                if (!ok) continue;
                this.obstacles.push({
                    id: this.nextFxId(),
                    kind: wreck ? 'wreck' : 'coral',
                    skin: wreck ? 'deco:chenchuanlin_chuanleigu' : 'deco:chenchuanlin_shanhucong',
                    x,
                    y,
                    radius,
                });
                placed = true;
            }
        }
    }

    /** 推进一个逻辑步。 */
    step (dt: number): void {
        if (this.paused || this.ended) return;
        // 三选一挂起：世界停住，等 choose / skip
        if (this.pendingChoice) return;
        // 有升级没发卡：先发卡（这一步不推进，表现层正好把面板摆出来）
        if (this.pendingLevelUps > 0) {
            this.offer();
            return;
        }
        this.time += dt;
        this.tick++;
        this.fxFrame.length = 0;

        // 延时动作（潮涌二次回卷等）
        if (this.delayed.length > 0) {
            const list = this.delayed;
            let w = 0;
            for (let i = 0; i < list.length; i++) {
                list[i].t -= dt;
                if (list[i].t <= 0) list[i].fn();
                else list[w++] = list[i];
            }
            list.length = w;
        }

        const list = this.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            e.px = e.x;
            e.py = e.y;
        }

        // 骨墙寿命
        if (this.walls.length > 0) {
            let w = 0;
            for (let i = 0; i < this.walls.length; i++) {
                this.walls[i].life -= dt;
                if (this.walls[i].life > 0) this.walls[w++] = this.walls[i];
            }
            this.walls.length = w;
        }

        this.spatial.rebuild(this);
        for (let i = 0; i < this.systems.length; i++) this.systems[i].update(this, dt);
    }

    // ───────── 生成 ─────────

    private spawnPlayer (): void {
        const row = this.cfg.get<PlayerRow>('player', this.playerId);
        const m = this.mods;
        const e = createEntity(this.nextId++, 'player', row.id, row.skin);
        e.maxHp = row.maxHp + (m.maxHpAdd || 0);
        e.hp = e.maxHp;
        e.atk = row.atk + (m.atkAdd || 0);
        e.armor = row.armor + (m.armorAdd || 0);
        e.baseArmor = e.armor;
        e.moveSpeed = row.moveSpeed * (1 + (m.moveSpeedPct || 0));
        e.critRate = row.critRate + (m.critRateAdd || 0);
        e.critMult = row.critMult;
        e.radius = row.radius;
        e.x = 0;
        e.y = 0;
        e.px = 0;
        e.py = 0;

        // 起始等级补偿：把 startLevel 之前每一级的成长一次性结清
        const levels = this.cfg.table<LevelRow>('level');
        let lv = 1;
        let atkAdd = 0;
        let hpAdd = 0;
        for (let i = 0; i < levels.length; i++) {
            if (levels[i].level >= this.run.startLevel) break;
            atkAdd += levels[i].atkAdd;
            hpAdd += levels[i].maxHpAdd;
            lv = levels[i].level + 1;
        }
        e.atk += atkAdd;
        e.maxHp += hpAdd;
        e.hp = e.maxHp;
        this.stats.level = lv;
        const trait = row.trait;
        // 【见习】起始等级补偿也要结清已跨过的每 N 级全属性加成（第四包盘点补齐：
        // 此前深层开局少吃 5/10/15 级的 +5%，与真实跨层携带口径不一致）
        if (trait && trait.levelBonus) {
            for (let reached = 2; reached <= lv; reached++) {
                if (reached % trait.levelBonus.every !== 0) continue;
                const pct = trait.levelBonus.pct;
                e.atk *= 1 + pct;
                e.maxHp = Math.round(e.maxHp * (1 + pct));
                e.moveSpeed *= 1 + pct;
            }
            e.hp = e.maxHp;
        }
        // 【潮佑】开局先给一次护盾倒计时
        if (trait && trait.shield) e.shieldTimer = trait.shield.interval;

        this.entities.push(e);
        this.player = e;
    }

    /**
     * 在玩家可见矩形外刷一只敌人（大世界：屏幕外进来，不在脸上刷新）。
     * 可见矩形按「相机钳制后的中心」估算（与 view 层相机同口径），
     * 候选点取矩形外扩 spawnMargin 的周界，夹回世界边界后仍须在可见区外且够远；
     * 多次采样取最优（玩家贴角时周界大半在界外，靠采样找合法点）。
     */
    spawnEnemy (enemyId: string): Entity | null {
        const p = this.player;
        if (!p) return null;
        const row = this.cfg.get<EnemyRow>('enemy', enemyId);
        const pos = this.offscreenPosition(row.radius);
        return this.createEnemy(row, pos.x, pos.y);
    }

    /** 可见矩形外的一个合法刷怪点（刷怪 / 回收共用）。 */
    offscreenPosition (radius: number): { x: number; y: number } {
        const p = this.player as Entity;
        const sp = this.run.spawn;
        const a = this.arena;
        const wcfg = this.cfg.get<CoreRow>('core', 'core').world;
        // 第三包相机缩放：可见世界范围 = 设计分辨率 / zoom，刷怪环随之收缩
        const zoom = this.cameraZoom > 0 ? this.cameraZoom : (wcfg.cameraZoom > 0 ? wcfg.cameraZoom : 1);
        const viewHalfW = wcfg.viewHalfW / zoom;
        const viewHalfH = wcfg.viewHalfH / zoom;
        const hw = viewHalfW + wcfg.spawnMargin;
        const hh = viewHalfH + wcfg.spawnMargin;
        // 相机中心估算：跟随玩家但钳制在世界内（与 BattleView 同公式）
        const camX = clamp(p.x, a.minX + viewHalfW, a.maxX - viewHalfW);
        const camY = clamp(p.y, a.minY + viewHalfH, a.maxY - viewHalfH);
        let bestX = p.x;
        let bestY = p.y;
        let bestScore = -1e18;
        for (let tries = 0; tries < 16; tries++) {
            // 矩形周界均匀采样
            const per = 4 * (hw + hh);
            let t = this.rng.next() * per;
            let x = 0;
            let y = 0;
            if (t < 2 * hw) { x = -hw + t; y = -hh; }
            else if (t < 2 * hw + 2 * hh) { t -= 2 * hw; x = hw; y = -hh + t; }
            else if (t < 4 * hw + 2 * hh) { t -= 2 * hw + 2 * hh; x = hw - t; y = hh; }
            else { t -= 4 * hw + 2 * hh; x = -hw; y = hh - t; }
            x = clamp(p.x + x, a.minX + radius, a.maxX - radius);
            y = clamp(p.y + y, a.minY + radius, a.maxY - radius);
            const dx = x - p.x;
            const dy = y - p.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const inView = Math.abs(x - camX) <= viewHalfW + 40
                && Math.abs(y - camY) <= viewHalfH + 40;
            // 合法点优先（可见区外 + 够远），其次离玩家越远越好
            let score = dist;
            if (inView) score -= 100000;
            if (dist < sp.minPlayerDist) score -= 50000;
            if (score > bestScore) {
                bestScore = score;
                bestX = x;
                bestY = y;
            }
            if (!inView && dist >= sp.minPlayerDist) break;
        }
        return { x: bestX, y: bestY };
    }

    /** 在指定位置刷一只敌人（召唤 / 分裂用），spread > 0 时在周围随机散开。 */
    spawnEnemyAt (enemyId: string, x: number, y: number, spread = 0): Entity | null {
        const row = this.cfg.get<EnemyRow>('enemy', enemyId);
        let px = x;
        let py = y;
        if (spread > 0) {
            const ang = this.rng.range(0, Math.PI * 2);
            const dist = this.rng.range(spread * 0.4, spread);
            px += Math.cos(ang) * dist;
            py += Math.sin(ang) * dist;
        }
        return this.createEnemy(row, px, py);
    }

    private createEnemy (row: EnemyRow, x: number, y: number): Entity {
        const a = this.arena;
        const e = createEntity(this.nextId++, 'enemy', row.id, row.skin);
        // GDD 7.1 / 7.4：潮孽乘层系数；潮主生命与伤害是绝对值
        const boss = row.tier === 'boss';
        e.maxHp = boss ? row.hp : Math.round(row.hp * this.run.hpMult);
        e.atk = boss ? row.atk : row.atk * this.run.dmgMult;
        // 无尽模式（第四包）：在层系数之上按波次乘算成长，潮主同样吃成长
        // （否则周期潮主后期成纸糊；招式伤害是表内绝对值，不在此缩放）
        if (this.endless && this.endlessWave > 1) {
            const ecfg = this.cfg.get<CoreRow>('core', 'core').endless;
            const n = this.endlessWave - 1;
            e.maxHp = Math.round(e.maxHp * Math.pow(1 + ecfg.hpGrowthPerWave, n));
            e.atk *= Math.pow(1 + ecfg.dmgGrowthPerWave, n);
        }
        e.hp = e.maxHp;
        e.armor = row.armor;
        e.moveSpeed = row.moveSpeed * (boss ? 1 : this.run.speedMult);
        e.frontReduce = row.frontReduce;
        e.behavior = row.behavior;
        e.range = row.range;
        e.contactCooldown = row.contactCooldown;
        e.attackActionTime = row.attackActionTime;
        e.value = row.xp * this.run.xpMult;
        e.radius = row.radius;
        e.tier = row.tier;
        e.backMult = row.backMult || 0;
        e.keepRange = row.keepRange || 0;
        e.stationary = !!row.stationary;
        if (row.moves) {
            for (let i = 0; i < row.moves.length; i++) e.moveCds.push(1.6 + i * 0.9);
        }
        e.x = clamp(x, a.minX + row.radius, a.maxX - row.radius);
        e.y = clamp(y, a.minY + row.radius, a.maxY - row.radius);
        // 刷怪点落在障碍物里时先推出（第四包），免得敌人卡在沉船/珊瑚里
        this.collideObstacles(e);
        e.px = e.x;
        e.py = e.y;
        e.baseAction = 'move';
        e.action = 'move';
        this.entities.push(e);
        this.stats.spawned++;
        return e;
    }

    /**
     * 出一颗子弹（玩家武器 / 敌人远程共用）。
     * weapon 传入时，追踪 / 溅射 / 击退跟着武器走；敌方弹不计入玩家 shots。
     */
    spawnBullet (bulletId: string, from: Entity, angle: number, weaponMult: number, weapon?: WeaponRow, origin?: { x: number; y: number }): Entity {
        const row = this.cfg.get<BulletRow>('bullet', bulletId);
        const e = createEntity(this.nextId++, 'bullet', row.id, row.skin);
        e.radius = row.radius;
        e.life = row.life;
        e.pierce = row.pierce;
        e.mult = weaponMult * row.damageMult;
        e.hostile = row.hostile;
        e.atk = from.atk;
        if (weapon) {
            e.homing = weapon.homing;
            e.splashRadius = weapon.splashRadius;
            e.splashMult = weapon.splashMult;
            e.knockback = weapon.knockback;
        }
        e.vx = Math.cos(angle) * row.speed;
        e.vy = Math.sin(angle) * row.speed;
        const ox = origin ? origin.x : from.x;
        const oy = origin ? origin.y : from.y;
        e.x = ox;
        e.y = oy;
        e.px = ox;
        e.py = oy;
        e.facingX = Math.cos(angle);
        e.facingY = Math.sin(angle);
        this.entities.push(e);
        if (!row.hostile) {
            this.stats.shots++;
            this.events.emit('BulletFired', { id: e.id, x: e.x, y: e.y });
        }
        return e;
    }

    /** 敌人死亡掉落（经验宝石）。 */
    dropFrom (src: Entity): Entity | null {
        if (src.kind !== 'enemy') return null;
        const er = this.cfg.get<EnemyRow>('enemy', src.refId);
        return this.dropPickup(er.dropId, src.x, src.y, src.value);
    }

    /** 在 (x,y) 掉一个拾取物（治疗鱼 / 潮币 / 经验宝石）。 */
    dropPickup (dropId: string, x: number, y: number, value = 0): Entity | null {
        const dr = this.cfg.get<DropRow>('drop', dropId);
        const e = createEntity(this.nextId++, 'pickup', dr.id, dr.skin);
        e.radius = dr.radius;
        e.value = value;
        e.x = x;
        e.y = y;
        e.px = x;
        e.py = y;
        this.entities.push(e);
        return e;
    }

    // ───────── 状态变更 ─────────

    /** 实体死亡：播死亡动作、掉落、广播；玩家死亡则本局结束。 */
    kill (e: Entity): void {
        if (!e.alive) return;
        e.alive = false;
        e.hp = 0;
        e.vx = 0;
        e.vy = 0;
        const deathTime = e.kind === 'enemy'
            ? this.cfg.get<EnemyRow>('enemy', e.refId).deathTime
            : (e.kind === 'player' ? this.cfg.get<PlayerRow>('player', e.refId).deathTime : 0);
        playAction(e, 'death', deathTime);
        e.removeIn = deathTime;

        this.events.emit('EntityDied', { id: e.id, kind: e.kind, refId: e.refId, x: e.x, y: e.y });

        if (e.kind === 'enemy') {
            this.stats.kills++;
            if (this.tide.isWet(e)) this.stats.killsWet++;
            else this.stats.killsDry++;
            this.dropFrom(e);
            this.onKill(e);
            this.onTierDeath(e);
        } else if (e.kind === 'player') {
            this.end('defeat');
        }
    }

    /** 击杀触发：【吞噬】每次击杀 +ATK（本局有上限）；毒藻云在尸体处留云。 */
    private onKill (e: Entity): void {
        const p = this.player;
        if (!p || !p.alive) return;

        const trait = this.cfg.get<PlayerRow>('player', p.refId).trait;
        if (trait && trait.killAtk) {
            const k = trait.killAtk;
            const room = k.max - p.killAtkGain;
            if (room > 0) {
                const gain = Math.min(k.per, room);
                p.killAtkGain += gain;
                p.atk += gain;
            }
        }

        // 残羽掉落（GDD：潮生怪死亡 8%）+ 拾骨【鸦群】击杀概率召鸦灵
        const healCfg = this.cfg.get<CoreRow>('core', 'core').heal;
        if (e.tier === 'minion' && this.rng.chance(healCfg.featherDropChance)) {
            this.dropPickup('feather', e.x, e.y);
        }
        const crowTrait = trait && trait.crow ? trait.crow : null;
        if (crowTrait && this.rng.chance(crowTrait.killChance)) this.spawnTraitCrow();

        // 毒藻云（zoneKill）：按概率在尸体处留下毒云
        const inst = this.skills.find('duzaoyun');
        if (inst) {
            const row = this.cfg.get<SkillRow>('skill', 'duzaoyun');
            const prm = paramsOf(row, inst);
            if (this.rng.chance(prm.chance || 0)) this.skillSys.spawnCloud(this, p, row, prm, e.x, e.y);
        }
    }

    /** 潮孽 / 潮主死亡：掉落 + 双生狂暴 + 潮主通关。 */
    private onTierDeath (e: Entity): void {
        const row = this.cfg.get<EnemyRow>('enemy', e.refId);
        if (row.tier === 'minion') return;

        // 双生潮灵：同伴狂暴（攻速 +50%、移速 +20%）
        if (row.partnerEnrage) {
            const list = this.entities;
            for (let i = 0; i < list.length; i++) {
                const o = list[i];
                if (o === e || o.kind !== 'enemy' || !o.alive || o.refId !== e.refId || o.enraged) continue;
                o.enraged = true;
                o.moveSpeed *= 1 + row.partnerEnrage.speedPct;
                o.contactCooldown /= 1 + row.partnerEnrage.atkSpeedPct;
            }
        }

        if (row.tier === 'elite') {
            this.coins += 20 * this.run.index;
            if (!e.summoned) {
                // 回血来源：击杀潮孽回复（第二包；GDD 精英掉落口径的可靠化）
                const p = this.player;
                if (p && p.alive) {
                    const pct = this.cfg.get<CoreRow>('core', 'core').heal.eliteKillPct;
                    this.healPlayer(Math.round(p.maxHp * pct), 'elite');
                }
                if (this.rng.chance(this.cfg.get<CoreRow>('core', 'core').heal.eliteFishChance)) this.dropPickup('heal_fish', e.x, e.y);
                // GDD 7.3：潮孽掉一张「稀有以上卡」（最低稀有度 core.eliteCardMinRarity）
                this.queueOffer(this.cfg.get<CoreRow>('core', 'core').eliteCardMinRarity);
            }
            if (this.endless) this.endlessElitesKilled++;
            this.events.emit('EliteKilled', { id: e.id, refId: e.refId, name: row.name });
            return;
        }

        // 潮主：潮币 + 治疗鱼 + 「稀有以上卡」保底 + 通关
        // 无尽模式（第四包）：击杀潮主只记纪录、发卡续打，不结束本局
        this.queueOffer(this.cfg.get<CoreRow>('core', 'core').eliteCardMinRarity);
        this.coins += Math.round(this.run.reward.clearCoins * 0.6);
        this.dropPickup('heal_fish', e.x, e.y);
        this.boss = null;
        this.events.emit('BossKilled', { id: e.id, refId: e.refId, name: row.name });
        if (this.endless) {
            this.endlessBossesKilled++;
            return;
        }
        this.cleared = true;
        this.end('timeout');
    }

    /** 清掉场上所有敌方弹幕（阶段转换用）。 */
    clearHostileBullets (): void {
        const list = this.entities;
        for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (b.kind === 'bullet' && b.hostile && b.alive) {
                b.alive = false;
                b.gone = true;
            }
        }
    }

    /** 新建一个共享血量组 id。 */
    nextHpGroup (): number {
        return this.hpGroupId++;
    }

    end (result: 'defeat' | 'timeout'): void {
        if (this.ended) return;
        this.ended = true;
        this.result = result;
        this.events.emit('RunEnded', { result, time: this.time });
    }

    /** 加经验并处理升级（升级数值来自 level 表；天赋「博闻」加成在这里生效）。 */
    addXp (value: number): void {
        const p = this.player;
        if (!p) return;
        this.stats.xp += value * (1 + (this.mods.xpPct || 0));
        for (;;) {
            const row = this.cfg.find<LevelRow>('level', String(this.stats.level));
            if (!row || this.stats.xp < row.xpNeed) break;
            this.stats.xp -= row.xpNeed;
            this.stats.level++;
            const pr = this.cfg.get<PlayerRow>('player', p.refId);
            p.atk += row.atkAdd;
            p.maxHp += row.maxHpAdd;
            const healAmt = Math.round(p.maxHp * row.healPct) + row.healFlat;
            this.healPlayer(healAmt, 'level', true);

            // 【见习】每 N 级全属性 +pct
            const trait = this.cfg.get<PlayerRow>('player', p.refId).trait;
            if (trait && trait.levelBonus && this.stats.level % trait.levelBonus.every === 0) {
                const pct = trait.levelBonus.pct;
                const before = p.maxHp;
                p.atk *= 1 + pct;
                p.maxHp = Math.round(p.maxHp * (1 + pct));
                p.moveSpeed *= 1 + pct;
                p.hp += p.maxHp - before;
            }
            // 升级回满一次无敌窗口，避免升级瞬间被围死
            p.hurtLock = Math.max(p.hurtLock, pr.hurtCooldown);
            this.queueOffer(null);
            this.events.emit('LevelUp', { level: this.stats.level });
        }
    }

    /** 破绽判定（方案 4.6.4）：冻结 / 眩晕 / 减速中的敌人吃 exposedMult。 */
    isExposed (e: Entity): boolean {
        return e.freezeTime > 0 || e.stunTime > 0 || e.slowPct > 0;
    }

    // ───────── 三选一 ─────────

    /** 排一组三选一（minRarity 非空 = 保底稀有，潮孽 / 潮主掉落）。 */
    queueOffer (minRarity: SkillRarity | null): void {
        this.pendingLevelUps++;
        this.offerMinRarity.push(minRarity);
    }

    /** 发一组三选一卡牌（世界停住，等 choose / skip）。 */
    private offer (): void {
        this.pendingLevelUps--;
        this.currentOfferMin = this.offerMinRarity.length > 0 ? this.offerMinRarity.shift()! : null;
        this.pendingChoice = this.skills.offer(this.currentOfferMin);
        this.events.emit('SkillOffer', { cards: this.pendingChoice, minRarity: this.currentOfferMin });
    }

    /** 选第 i 张。 */
    choose (i: number): void {
        const cards = this.pendingChoice;
        if (!cards || cards.length === 0) return;
        const card = cards[i >= 0 && i < cards.length ? i : 0];
        this.skills.apply(card);
        this.pendingChoice = null;
        this.events.emit('SkillChosen', { id: card.id, kind: card.kind });
    }

    /** 刷新卡组（还有免费次数才成功）。 */
    refresh (): boolean {
        if (!this.pendingChoice) return false;
        const next = this.skills.refresh(this.currentOfferMin);
        if (!next) return false;
        this.pendingChoice = next;
        this.events.emit('SkillOffer', { cards: next });
        return true;
    }

    /** 跳过：拿 SKIP_COINS 局内潮币。 */
    skip (): void {
        if (!this.pendingChoice) return;
        this.coins += SKIP_COINS;
        this.pendingChoice = null;
        this.events.emit('SkillChosen', { id: 'skip', kind: 'skip' });
    }

    /** 无头 bot 用：按「强化 > 新技能 > 随机」自动选。 */
    autoChoose (): void {
        const cards = this.pendingChoice;
        if (!cards) return;
        let idx = 0;
        for (let i = 0; i < cards.length; i++) {
            if (cards[i].kind === 'upgrade') { idx = i; break; }
            if (cards[i].kind === 'new') idx = i;
        }
        this.choose(idx);
    }

    // ───────── 休息三选一（第四包） ─────────

    /** 选休息三选一的第 i 项（0 回血 / 1 攻击 / 2 潮币，数值 core.rest）。 */
    chooseRest (i: number): void {
        const pending = this.pendingRestChoice;
        if (!pending) return;
        const opt = pending.options[i >= 0 && i < pending.options.length ? i : 0];
        const p = this.player;
        if (p && p.alive) {
            if (opt.id === 'heal') {
                this.healPlayer(Math.round(p.maxHp * opt.value), 'rest');
            } else if (opt.id === 'atk') {
                p.atk *= 1 + opt.value;
            } else {
                this.coins += opt.value;
            }
        }
        this.pendingRestChoice = null;
        this.events.emit('RestChoiceChosen', { campfireId: pending.campfireId, optionId: opt.id });
    }

    /** 无头 bot 用：休息三选一默认选回血，不卡死。 */
    autoChooseRest (): void {
        if (this.pendingRestChoice) this.chooseRest(0);
    }

    /** 无尽模式结算纪录（第四包）：波次 / 存活时长 / 击杀等，供 meta 持久化。 */
    endlessRecord (): EndlessRecord {
        return {
            playerId: this.playerId,
            runId: this.run.id,
            wave: this.endlessWave,
            timeSec: Math.round(this.time * 10) / 10,
            kills: this.stats.kills,
            level: this.stats.level,
            coins: this.coins,
            elitesKilled: this.endlessElitesKilled,
            bossesKilled: this.endlessBossesKilled,
            result: this.result,
        };
    }

    /** 表现层特效 id（稳定且不与实体 id 冲突）。 */
    nextFxId (): number {
        return this.fxId++;
    }

    /** 延时执行一个动作（秒）。 */
    after (sec: number, fn: () => void): void {
        this.delayed.push({ t: sec, fn });
    }

    /** 把实体沿 (dx,dy) 推一段距离并夹回战场（近战 / 子弹击退用）。 */
    push (e: Entity, dx: number, dy: number): void {
        const a = this.arena;
        e.x = clamp(e.x + dx, a.minX + e.radius, a.maxX - e.radius);
        e.y = clamp(e.y + dy, a.minY + e.radius, a.maxY - e.radius);
        this.collideWalls(e);
    }

    /**
     * 障碍物碰撞（第四包）：把圆实体推出沉船残骸 / 珊瑚礁的圆形阻挡区。
     * 玩家（PlayerSystem）与敌人（EnemySystem）移动后经 collideWalls 一并调用。
     */
    collideObstacles (e: Entity): void {
        for (let i = 0; i < this.obstacles.length; i++) {
            const o = this.obstacles[i];
            const dx = e.x - o.x;
            const dy = e.y - o.y;
            const rr = o.radius + e.radius;
            const d2 = dx * dx + dy * dy;
            if (d2 >= rr * rr) continue;
            if (d2 < 0.0001) {
                e.x = o.x + rr;
                continue;
            }
            const d = Math.sqrt(d2);
            e.x = o.x + (dx / d) * rr;
            e.y = o.y + (dy / d) * rr;
        }
    }

    /** 点是否在障碍物内（玩家子弹判定，pad = 子弹半径；与骨墙同口径只挡玩家弹）。 */
    pointInObstacle (x: number, y: number, pad: number): boolean {
        for (let i = 0; i < this.obstacles.length; i++) {
            const o = this.obstacles[i];
            const dx = x - o.x;
            const dy = y - o.y;
            const rr = o.radius + pad;
            if (dx * dx + dy * dy <= rr * rr) return true;
        }
        return false;
    }

    /**
     * 骨墙碰撞：把圆实体推出定向矩形（挡移动，GDD 7.4），并一并处理地图障碍物。
     * 移动系统每步调用；召唤物（鸦灵 / 潮灵）不走这里（飞行单位）。
     */
    collideWalls (e: Entity): void {
        this.collideObstacles(e);
        for (let i = 0; i < this.walls.length; i++) {
            const w = this.walls[i];
            const dx = e.x - w.x;
            const dy = e.y - w.y;
            const reach = w.len / 2 + e.radius;
            if (dx * dx + dy * dy > reach * reach + w.width * w.width) continue;
            const c = Math.cos(-w.ang);
            const sn = Math.sin(-w.ang);
            const lx = dx * c - dy * sn;
            const ly = dx * sn + dy * c;
            const hl = w.len / 2;
            const hwid = w.width / 2;
            const qx = clamp(lx, -hl, hl);
            const qy = clamp(ly, -hwid, hwid);
            let ox = lx - qx;
            let oy = ly - qy;
            const d2 = ox * ox + oy * oy;
            if (d2 >= e.radius * e.radius) continue;
            if (d2 < 0.0001) {
                // 圆心在墙内：沿短轴（宽度方向）推出
                oy = ly >= 0 ? hwid + e.radius - ly : -(hwid + e.radius + ly);
                ox = 0;
            } else {
                const d = Math.sqrt(d2);
                const pushDist = e.radius - d;
                ox = (ox / d) * pushDist;
                oy = (oy / d) * pushDist;
            }
            const c2 = Math.cos(w.ang);
            const s2 = Math.sin(w.ang);
            e.x += ox * c2 - oy * s2;
            e.y += ox * s2 + oy * c2;
        }
    }

    /** 点是否在骨墙内（玩家子弹判定，pad = 子弹半径）。 */
    pointInWall (x: number, y: number, pad: number): boolean {
        for (let i = 0; i < this.walls.length; i++) {
            const w = this.walls[i];
            const dx = x - w.x;
            const dy = y - w.y;
            const reach = w.len / 2 + pad;
            if (dx * dx + dy * dy > reach * reach + w.width * w.width) continue;
            const c = Math.cos(-w.ang);
            const sn = Math.sin(-w.ang);
            const lx = dx * c - dy * sn;
            const ly = dx * sn + dy * c;
            if (Math.abs(lx) <= w.len / 2 + pad && Math.abs(ly) <= w.width / 2 + pad) return true;
        }
        return false;
    }

    /**
     * 玩家回血唯一入口：供给量（含溢出）与实际回复量双记账 + 按来源埋点。
     * 掉血/回血比用供给口径（实际回复受血量上限约束，比值恒 >1 无标定意义）。
     * quiet = 持续型来源（篝火 / 满格 / 特质再生），不发飘字事件免刷屏。
     * 返回实际回复量（篝火预算按实际消耗）。
     */
    healPlayer (amount: number, source: string, quiet = false): number {
        const p = this.player;
        if (!p || !p.alive || amount <= 0) return 0;
        const actual = Math.min(amount, p.maxHp - p.hp);
        this.stats.healTaken += amount;
        this.stats.healBySource[source] = (this.stats.healBySource[source] || 0) + amount;
        if (actual <= 0) return 0;
        p.hp += actual;
        this.stats.healActual += actual;
        if (!quiet && actual >= 1) {
            this.events.emit('PlayerHealed', { amount: Math.round(actual), x: p.x, y: p.y, source });
        }
        return actual;
    }

    /** 拾骨【鸦群】生成一只鸦灵（场上上限 cap；振羽鸦灵不计入）。返回是否生成。 */
    spawnTraitCrow (): boolean {
        const p = this.player;
        if (!p || !p.alive) return false;
        const trait = this.cfg.get<PlayerRow>('player', p.refId).trait;
        if (!trait || !trait.crow) return false;
        let have = 0;
        for (let i = 0; i < this.summons.length; i++) {
            if (this.summons[i].skillId === 'traitCrow') have++;
        }
        if (have >= trait.crow.cap) return false;
        this.summons.push({
            id: this.nextFxId(),
            kind: 'crow',
            skin: 'summon:yalin',
            x: p.x,
            y: p.y,
            px: p.x,
            py: p.y,
            angle: 0,
            life: trait.crow.life,
            interval: trait.crow.hitInterval,
            cd: 0,
            dmg: trait.crow.dmg,
            crit: false,
            targetId: 0,
            skillId: 'traitCrow',
            persist: trait.crow.life,
            hitCd: 0,
        });
        return true;
    }

    /** 最小埋点快照（局末由表现层落盘，见 Meta.recordAnalytics）。 */
    analytics (): { [k: string]: any } {
        const st = this.stats;
        return {
            char: this.playerId,
            layer: this.run.id,
            result: this.result,
            cleared: this.cleared,
            time: Math.round(this.time * 10) / 10,
            level: st.level,
            kills: st.kills,
            killsWet: st.killsWet,
            killsDry: st.killsDry,
            hurtCount: st.hurtCount,
            damageTaken: Math.round(st.damageTaken),
            damageBySource: Object.assign({}, st.damageBySource),
            healTaken: Math.round(st.healTaken),
            healActual: Math.round(st.healActual),
            healBySource: Object.assign({}, st.healBySource),
            wingFullRatio: this.time > 0 ? Math.round((this.wing.fullTime / this.time) * 1000) / 1000 : 0,
            wingFlaps: this.wing.flaps,
            tideLow: Math.round(this.tide.timeLow),
            tideMid: Math.round(this.tide.timeMid),
            tideHigh: Math.round(this.tide.timeHigh),
            playerWetTime: Math.round(this.tide.playerWetTime),
            spawned: st.spawned,
            pickups: st.pickups,
            coins: this.coins,
        };
    }

    countAlive (kind: Entity['kind']): number {
        let n = 0;
        const list = this.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind === kind && e.alive) n++;
        }
        return n;
    }

    /** 摘掉已经播完死亡动画的实体。 */
    sweep (): void {
        const list = this.entities;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.gone) continue;
            list[w++] = e;
        }
        list.length = w;
    }
}
