// World（工作流 B1）：持有全部实体 + 一组 System，按固定步长推进。
//
// 运行模型（方案 3.5）：
//   acc += dt; while (acc >= STEP) { world.step(STEP); acc -= STEP; }
//   alpha = acc / STEP; view.sync(world, alpha)
// 逻辑 30Hz 与帧率解耦，渲染按 alpha 插值位置；领域层只读输入、只写事件，不碰 cc。
import { ConfigManager } from '../../data/ConfigManager';
import { Random } from '../../core/Random';
import { EventBus } from '../../core/EventBus';
import { BulletRow, DropRow, EnemyRow, LevelRow, PlayerRow, RunRow, WeaponRow } from '../../data/tables';
import { createEntity, Entity, playAction } from './Entity';
import { BattleEvents } from './Events';
import { SpatialIndex } from './SpatialIndex';
import { DamageSystem } from './DamageSystem';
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
    xp: number;
    level: number;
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
    /** 局内潮币（跳过三选一 +15；潮孽 / 潮主掉落；结算时并入） */
    coins = 0;
    /** 预警与持续区域（TelegraphSystem 推进） */
    telegraphs: Telegraph[] = [];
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
        xp: 0,
        level: 1,
    };

    /** 本局生效的天赋加成 */
    readonly mods: RunMods;
    /** 本局使用的角色行 id */
    readonly playerId: string;

    private systems: System[];
    private nextId = 1;
    private fxId = 100000;
    private delayed: { t: number; fn: () => void }[] = [];

    constructor (cfg: ConfigManager, seed: number, runId = 'layer1', playerId = 'axi', mods: RunMods = {}) {
        this.cfg = cfg;
        this.rng = new Random(seed);
        this.run = cfg.get<RunRow>('run', runId);
        this.playerId = playerId;
        this.mods = mods;
        this.arena = {
            minX: -this.run.arena.w / 2,
            maxX: this.run.arena.w / 2,
            minY: -this.run.arena.h / 2,
            maxY: this.run.arena.h / 2,
        };
        this.skills = new RunSkills(this);
        this.systems = [
            new PlayerSystem(),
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
        // 【潮佑】开局先给一次护盾倒计时
        const trait = row.trait;
        if (trait && trait.shield) e.shieldTimer = trait.shield.interval;

        this.entities.push(e);
        this.player = e;
    }

    /** 在玩家周围环形刷一只敌人，落在战场边界内且与玩家保持最小距离。 */
    spawnEnemy (enemyId: string): Entity | null {
        const p = this.player;
        if (!p) return null;
        const row = this.cfg.get<EnemyRow>('enemy', enemyId);
        const sp = this.run.spawn;
        const a = this.arena;
        let x = 0;
        let y = 0;
        for (let tries = 0; tries < 8; tries++) {
            const ang = this.rng.range(0, Math.PI * 2);
            const dist = this.rng.range(sp.ringMin, sp.ringMax);
            x = clamp(p.x + Math.cos(ang) * dist, a.minX + row.radius, a.maxX - row.radius);
            y = clamp(p.y + Math.sin(ang) * dist, a.minY + row.radius, a.maxY - row.radius);
            const dx = x - p.x;
            const dy = y - p.y;
            if (dx * dx + dy * dy >= sp.minPlayerDist * sp.minPlayerDist) break;
        }
        return this.createEnemy(row, x, y);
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
        e.hp = e.maxHp;
        e.atk = boss ? row.atk : row.atk * this.run.dmgMult;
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
            if (this.rng.chance(0.25)) this.dropPickup('heal_fish', e.x, e.y);
            // GDD 7.3：潮孽掉一张「稀有以上卡」——本地先给一次普通三选一（保底稀有待补）
            this.pendingLevelUps++;
            this.events.emit('EliteKilled', { id: e.id, refId: e.refId, name: row.name });
            return;
        }

        // 潮主：潮币 + 治疗鱼 + 通关
        this.coins += Math.round(this.run.reward.clearCoins * 0.6);
        this.dropPickup('heal_fish', e.x, e.y);
        this.cleared = true;
        this.boss = null;
        this.events.emit('BossKilled', { id: e.id, refId: e.refId, name: row.name });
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
            p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * row.healPct) + row.healFlat);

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
            this.pendingLevelUps++;
            this.events.emit('LevelUp', { level: this.stats.level });
        }
    }

    /** 破绽判定（方案 4.6.4）：冻结 / 眩晕 / 减速中的敌人吃 exposedMult。 */
    isExposed (e: Entity): boolean {
        return e.freezeTime > 0 || e.stunTime > 0 || e.slowPct > 0;
    }

    // ───────── 三选一 ─────────

    /** 发一组三选一卡牌（世界停住，等 choose / skip）。 */
    private offer (): void {
        this.pendingLevelUps--;
        this.pendingChoice = this.skills.offer();
        this.events.emit('SkillOffer', { cards: this.pendingChoice });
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
        const next = this.skills.refresh();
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
