"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.World = void 0;
const Random_1 = require("../../core/Random");
const EventBus_1 = require("../../core/EventBus");
const Entity_1 = require("./Entity");
const SpatialIndex_1 = require("./SpatialIndex");
const DamageSystem_1 = require("./DamageSystem");
const PlayerSystem_1 = require("./systems/PlayerSystem");
const EnemySystem_1 = require("./systems/EnemySystem");
const StatusSystem_1 = require("./systems/StatusSystem");
const TelegraphSystem_1 = require("./systems/TelegraphSystem");
const BossSystem_1 = require("./systems/BossSystem");
const WeaponSystem_1 = require("./systems/WeaponSystem");
const SkillSystem_1 = require("./systems/SkillSystem");
const BulletSystem_1 = require("./systems/BulletSystem");
const PickupSystem_1 = require("./systems/PickupSystem");
const LifecycleSystem_1 = require("./systems/LifecycleSystem");
const Skills_1 = require("./Skills");
function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}
class World {
    constructor(cfg, seed, runId = 'layer1', playerId = 'axi', mods = {}) {
        this.events = new EventBus_1.EventBus();
        this.spatial = new SpatialIndex_1.SpatialIndex();
        this.damage = new DamageSystem_1.DamageSystem();
        this.status = new StatusSystem_1.StatusSystem();
        /** 技能系统实例（击杀触发毒藻云时要用它的 spawnCloud） */
        this.skillSys = new SkillSystem_1.SkillSystem();
        /** 表现层写入的输入（摇杆方向，长度 ≤ 1）。领域层不读屏幕坐标。 */
        this.input = { moveX: 0, moveY: 0 };
        this.entities = [];
        this.player = null;
        /** 技能生成的地面区域 / 召唤物（SkillSystem 推进） */
        this.zones = [];
        this.summons = [];
        /** 表现层特效：fxFrame 每步重建（常驻），fxOnce 一次性（带 life，到期移除） */
        this.fxFrame = [];
        this.fxOnce = [];
        /** 挂起的三选一卡组；非空时世界停住等玩家选 */
        this.pendingChoice = null;
        /** 还没发出去的升级次数（一次升多级时排队） */
        this.pendingLevelUps = 0;
        /** 局内潮币（跳过三选一 +15；潮孽 / 潮主掉落；结算时并入） */
        this.coins = 0;
        /** 预警与持续区域（TelegraphSystem 推进） */
        this.telegraphs = [];
        /** 当前潮主（层末才刷） */
        this.boss = null;
        this.bossSpawned = false;
        /** 下一个要刷的潮孽在 run.elites 里的下标 */
        this.eliteIdx = 0;
        /** 共享血量组（分裂克隆体用） */
        this.hpGroups = new Map();
        this.hpGroupId = 1;
        /** 击杀潮主通关 */
        this.cleared = false;
        this.time = 0;
        this.tick = 0;
        this.paused = false;
        this.ended = false;
        this.result = null;
        this.spawnTimer = 0;
        this.stats = {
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
        this.nextId = 1;
        this.fxId = 100000;
        this.delayed = [];
        this.cfg = cfg;
        this.rng = new Random_1.Random(seed);
        this.run = cfg.get('run', runId);
        this.playerId = playerId;
        this.mods = mods;
        this.arena = {
            minX: -this.run.arena.w / 2,
            maxX: this.run.arena.w / 2,
            minY: -this.run.arena.h / 2,
            maxY: this.run.arena.h / 2,
        };
        this.skills = new Skills_1.RunSkills(this);
        this.systems = [
            new PlayerSystem_1.PlayerSystem(),
            new EnemySystem_1.EnemySystem(),
            this.status,
            new BossSystem_1.BossSystem(),
            new TelegraphSystem_1.TelegraphSystem(),
            new WeaponSystem_1.WeaponSystem(),
            this.skillSys,
            new BulletSystem_1.BulletSystem(),
            new PickupSystem_1.PickupSystem(),
            new LifecycleSystem_1.LifecycleSystem(),
        ];
        this.spawnPlayer();
    }
    /** 推进一个逻辑步。 */
    step(dt) {
        if (this.paused || this.ended)
            return;
        // 三选一挂起：世界停住，等 choose / skip
        if (this.pendingChoice)
            return;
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
                if (list[i].t <= 0)
                    list[i].fn();
                else
                    list[w++] = list[i];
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
        for (let i = 0; i < this.systems.length; i++)
            this.systems[i].update(this, dt);
    }
    // ───────── 生成 ─────────
    spawnPlayer() {
        const row = this.cfg.get('player', this.playerId);
        const m = this.mods;
        const e = (0, Entity_1.createEntity)(this.nextId++, 'player', row.id, row.skin);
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
        const levels = this.cfg.table('level');
        let lv = 1;
        let atkAdd = 0;
        let hpAdd = 0;
        for (let i = 0; i < levels.length; i++) {
            if (levels[i].level >= this.run.startLevel)
                break;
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
        if (trait && trait.shield)
            e.shieldTimer = trait.shield.interval;
        this.entities.push(e);
        this.player = e;
    }
    /** 在玩家周围环形刷一只敌人，落在战场边界内且与玩家保持最小距离。 */
    spawnEnemy(enemyId) {
        const p = this.player;
        if (!p)
            return null;
        const row = this.cfg.get('enemy', enemyId);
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
            if (dx * dx + dy * dy >= sp.minPlayerDist * sp.minPlayerDist)
                break;
        }
        return this.createEnemy(row, x, y);
    }
    /** 在指定位置刷一只敌人（召唤 / 分裂用），spread > 0 时在周围随机散开。 */
    spawnEnemyAt(enemyId, x, y, spread = 0) {
        const row = this.cfg.get('enemy', enemyId);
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
    createEnemy(row, x, y) {
        const a = this.arena;
        const e = (0, Entity_1.createEntity)(this.nextId++, 'enemy', row.id, row.skin);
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
            for (let i = 0; i < row.moves.length; i++)
                e.moveCds.push(1.6 + i * 0.9);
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
    spawnBullet(bulletId, from, angle, weaponMult, weapon, origin) {
        const row = this.cfg.get('bullet', bulletId);
        const e = (0, Entity_1.createEntity)(this.nextId++, 'bullet', row.id, row.skin);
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
    dropFrom(src) {
        if (src.kind !== 'enemy')
            return null;
        const er = this.cfg.get('enemy', src.refId);
        return this.dropPickup(er.dropId, src.x, src.y, src.value);
    }
    /** 在 (x,y) 掉一个拾取物（治疗鱼 / 潮币 / 经验宝石）。 */
    dropPickup(dropId, x, y, value = 0) {
        const dr = this.cfg.get('drop', dropId);
        const e = (0, Entity_1.createEntity)(this.nextId++, 'pickup', dr.id, dr.skin);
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
    kill(e) {
        if (!e.alive)
            return;
        e.alive = false;
        e.hp = 0;
        e.vx = 0;
        e.vy = 0;
        const deathTime = e.kind === 'enemy'
            ? this.cfg.get('enemy', e.refId).deathTime
            : (e.kind === 'player' ? this.cfg.get('player', e.refId).deathTime : 0);
        (0, Entity_1.playAction)(e, 'death', deathTime);
        e.removeIn = deathTime;
        this.events.emit('EntityDied', { id: e.id, kind: e.kind, refId: e.refId, x: e.x, y: e.y });
        if (e.kind === 'enemy') {
            this.stats.kills++;
            this.dropFrom(e);
            this.onKill(e);
            this.onTierDeath(e);
        }
        else if (e.kind === 'player') {
            this.end('defeat');
        }
    }
    /** 击杀触发：【吞噬】每次击杀 +ATK（本局有上限）；毒藻云在尸体处留云。 */
    onKill(e) {
        const p = this.player;
        if (!p || !p.alive)
            return;
        const trait = this.cfg.get('player', p.refId).trait;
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
            const row = this.cfg.get('skill', 'duzaoyun');
            const prm = (0, Skills_1.paramsOf)(row, inst);
            if (this.rng.chance(prm.chance || 0))
                this.skillSys.spawnCloud(this, p, row, prm, e.x, e.y);
        }
    }
    /** 潮孽 / 潮主死亡：掉落 + 双生狂暴 + 潮主通关。 */
    onTierDeath(e) {
        const row = this.cfg.get('enemy', e.refId);
        if (row.tier === 'minion')
            return;
        // 双生潮灵：同伴狂暴（攻速 +50%、移速 +20%）
        if (row.partnerEnrage) {
            const list = this.entities;
            for (let i = 0; i < list.length; i++) {
                const o = list[i];
                if (o === e || o.kind !== 'enemy' || !o.alive || o.refId !== e.refId || o.enraged)
                    continue;
                o.enraged = true;
                o.moveSpeed *= 1 + row.partnerEnrage.speedPct;
                o.contactCooldown /= 1 + row.partnerEnrage.atkSpeedPct;
            }
        }
        if (row.tier === 'elite') {
            this.coins += 20 * this.run.index;
            if (this.rng.chance(0.25))
                this.dropPickup('heal_fish', e.x, e.y);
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
    clearHostileBullets() {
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
    nextHpGroup() {
        return this.hpGroupId++;
    }
    end(result) {
        if (this.ended)
            return;
        this.ended = true;
        this.result = result;
        this.events.emit('RunEnded', { result, time: this.time });
    }
    /** 加经验并处理升级（升级数值来自 level 表；天赋「博闻」加成在这里生效）。 */
    addXp(value) {
        const p = this.player;
        if (!p)
            return;
        this.stats.xp += value * (1 + (this.mods.xpPct || 0));
        for (;;) {
            const row = this.cfg.find('level', String(this.stats.level));
            if (!row || this.stats.xp < row.xpNeed)
                break;
            this.stats.xp -= row.xpNeed;
            this.stats.level++;
            const pr = this.cfg.get('player', p.refId);
            p.atk += row.atkAdd;
            p.maxHp += row.maxHpAdd;
            p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * row.healPct) + row.healFlat);
            // 【见习】每 N 级全属性 +pct
            const trait = this.cfg.get('player', p.refId).trait;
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
    isExposed(e) {
        return e.freezeTime > 0 || e.stunTime > 0 || e.slowPct > 0;
    }
    // ───────── 三选一 ─────────
    /** 发一组三选一卡牌（世界停住，等 choose / skip）。 */
    offer() {
        this.pendingLevelUps--;
        this.pendingChoice = this.skills.offer();
        this.events.emit('SkillOffer', { cards: this.pendingChoice });
    }
    /** 选第 i 张。 */
    choose(i) {
        const cards = this.pendingChoice;
        if (!cards || cards.length === 0)
            return;
        const card = cards[i >= 0 && i < cards.length ? i : 0];
        this.skills.apply(card);
        this.pendingChoice = null;
        this.events.emit('SkillChosen', { id: card.id, kind: card.kind });
    }
    /** 刷新卡组（还有免费次数才成功）。 */
    refresh() {
        if (!this.pendingChoice)
            return false;
        const next = this.skills.refresh();
        if (!next)
            return false;
        this.pendingChoice = next;
        this.events.emit('SkillOffer', { cards: next });
        return true;
    }
    /** 跳过：拿 SKIP_COINS 局内潮币。 */
    skip() {
        if (!this.pendingChoice)
            return;
        this.coins += Skills_1.SKIP_COINS;
        this.pendingChoice = null;
        this.events.emit('SkillChosen', { id: 'skip', kind: 'skip' });
    }
    /** 无头 bot 用：按「强化 > 新技能 > 随机」自动选。 */
    autoChoose() {
        const cards = this.pendingChoice;
        if (!cards)
            return;
        let idx = 0;
        for (let i = 0; i < cards.length; i++) {
            if (cards[i].kind === 'upgrade') {
                idx = i;
                break;
            }
            if (cards[i].kind === 'new')
                idx = i;
        }
        this.choose(idx);
    }
    /** 表现层特效 id（稳定且不与实体 id 冲突）。 */
    nextFxId() {
        return this.fxId++;
    }
    /** 延时执行一个动作（秒）。 */
    after(sec, fn) {
        this.delayed.push({ t: sec, fn });
    }
    /** 把实体沿 (dx,dy) 推一段距离并夹回战场（近战 / 子弹击退用）。 */
    push(e, dx, dy) {
        const a = this.arena;
        e.x = clamp(e.x + dx, a.minX + e.radius, a.maxX - e.radius);
        e.y = clamp(e.y + dy, a.minY + e.radius, a.maxY - e.radius);
    }
    countAlive(kind) {
        let n = 0;
        const list = this.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind === kind && e.alive)
                n++;
        }
        return n;
    }
    /** 摘掉已经播完死亡动画的实体。 */
    sweep() {
        const list = this.entities;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.gone)
                continue;
            list[w++] = e;
        }
        list.length = w;
    }
}
exports.World = World;
