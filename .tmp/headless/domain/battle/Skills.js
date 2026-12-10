"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RunSkills = exports.SKIP_COINS = void 0;
exports.diffText = diffText;
exports.paramsOf = paramsOf;
/** 槽位随角色等级解锁：开局 2 槽，4 / 8 / 13 / 18 级各 +1，上限 6（GDD 06.2） */
const SLOT_LEVELS = [4, 8, 13, 18];
const MAX_SLOTS = 6;
/** 每局免费刷新次数（GDD 06.7） */
const FREE_REFRESH = 2;
/** 跳过获得的局内潮币 */
exports.SKIP_COINS = 15;
const STAT_CARDS = [
    { id: 'atk', name: '潮涌之力', text: '攻击 +5%', apply: (p) => { p.atk *= 1.05; } },
    { id: 'hp', name: '潮甲加固', text: '最大生命 +20', apply: (p) => { p.maxHp += 20; p.hp += 20; } },
    { id: 'spd', name: '顺流', text: '移动速度 +4%', apply: (p) => { p.moveSpeed *= 1.04; } },
    { id: 'armor', name: '鳞片', text: '护甲 +1', apply: (p) => { p.armor += 1; p.baseArmor += 1; } },
];
/** 参数名 → [中文标签, 单位] */
const PARAM_LABEL = {
    count: ['数量', 'num'],
    radius: ['半径', 'px'],
    degPerSec: ['转速', 'deg'],
    hitCd: ['命中间隔', 'sec'],
    dmg: ['伤害', 'pct'],
    slowPct: ['减速', 'pct'],
    slowTime: ['减速时间', 'sec'],
    bleedChance: ['流血概率', 'pct'],
    bleedDps: ['流血', 'pct'],
    bleedTime: ['流血时间', 'sec'],
    erosionDps: ['蚀伤害', 'pct'],
    erosionTime: ['蚀时间', 'sec'],
    erosionMax: ['蚀叠层', 'num'],
    cd: ['冷却', 'sec'],
    splitCount: ['分裂数', 'num'],
    splitMult: ['分裂伤害', 'pct'],
    splitPierce: ['分裂穿透', 'num'],
    splitCrit: ['分裂可暴击', 'flag'],
    bounces: ['弹射次数', 'num'],
    decay: ['弹射衰减', 'pct'],
    length: ['长度', 'px'],
    width: ['宽度', 'px'],
    beams: ['道数', 'num'],
    spreadDeg: ['散射角', 'deg'],
    chance: ['触发概率', 'pct'],
    duration: ['持续', 'sec'],
    dps: ['每秒伤害', 'pct'],
    expandAt: ['扩散时间', 'sec'],
    expandMult: ['扩散倍率', 'num'],
    follow: ['跟随移动', 'flag'],
    delay: ['预警时间', 'sec'],
    stun: ['眩晕', 'sec'],
    pullTime: ['牵引时间', 'sec'],
    pull: ['牵引力', 'num'],
    fieldTime: ['引力场', 'sec'],
    fieldDps: ['引力场伤害', 'pct'],
    split: ['分裂道数', 'num'],
    freeze: ['冻结', 'sec'],
    vulnPct: ['易伤', 'pct'],
    interval: ['攻击间隔', 'sec'],
    crit: ['可暴击', 'flag'],
    persist: ['存在时间', 'sec'],
    knock: ['击退', 'px'],
    second: ['二次回卷', 'flag'],
    secondDmg: ['回卷伤害', 'pct'],
    distance: ['冲刺距离', 'px'],
    power: ['复制威力', 'pct'],
    times: ['次数', 'num'],
};
function fmt(v, unit) {
    if (unit === 'flag')
        return v ? '是' : '否';
    if (unit === 'pct')
        return Math.round(v * 100) + '%';
    if (unit === 'px')
        return v + 'px';
    if (unit === 'sec')
        return v + 's';
    if (unit === 'deg')
        return v + '°';
    return String(v);
}
/** 两级参数的差值文案（强化卡用）。 */
function diffText(a, b) {
    const parts = [];
    const keys = Object.keys(PARAM_LABEL);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const av = a[k];
        const bv = b[k];
        if (bv === undefined)
            continue;
        if (av === bv)
            continue;
        const lab = PARAM_LABEL[k];
        parts.push(lab[0] + ' ' + (av === undefined ? fmt(bv, lab[1]) : fmt(av, lab[1]) + ' → ' + fmt(bv, lab[1])));
    }
    return parts.slice(0, 4).join('\n');
}
/** 取某个技能实例当前生效的参数（当前等级 + 觉醒覆盖）。 */
function paramsOf(row, inst) {
    const levels = row.levels || [];
    const base = levels[Math.min(inst.level, levels.length) - 1] || {};
    if (inst.awake && row.awake && row.awake.params) {
        const merged = {};
        const bk = Object.keys(base);
        for (let i = 0; i < bk.length; i++)
            merged[bk[i]] = base[bk[i]];
        const ak = Object.keys(row.awake.params);
        for (let i = 0; i < ak.length; i++)
            merged[ak[i]] = row.awake.params[ak[i]];
        return merged;
    }
    return base;
}
class RunSkills {
    constructor(world) {
        this.actives = [];
        this.passives = [];
        /** 剩余免费刷新次数 */
        this.refreshesLeft = FREE_REFRESH;
        /** 回声潮要复制的「最近一次释放的主动技能」 */
        this.lastCast = null;
        // 被动汇总（每层累加）
        this.dmgPct = 0;
        this.cdrPct = 0;
        this.radiusPct = 0;
        this.pickupPct = 0;
        this.coinPct = 0;
        this.wingMax = 0;
        this.world = world;
    }
    // ───────── 查询 ─────────
    /** 当前等级下的槽位数（主动 / 被动同节奏） */
    slots() {
        const lv = this.world.stats.level;
        let n = 2;
        for (let i = 0; i < SLOT_LEVELS.length; i++) {
            if (lv >= SLOT_LEVELS[i])
                n++;
        }
        return n > MAX_SLOTS ? MAX_SLOTS : n;
    }
    find(id) {
        for (let i = 0; i < this.actives.length; i++)
            if (this.actives[i].id === id)
                return this.actives[i];
        for (let i = 0; i < this.passives.length; i++)
            if (this.passives[i].id === id)
                return this.passives[i];
        return null;
    }
    levelOf(id) {
        const inst = this.find(id);
        return inst ? inst.level : 0;
    }
    maxLevelOf(row) {
        return row.kind === 'active' ? 5 : (row.maxLevel || 1);
    }
    /** 可强化的已拥有技能（觉醒后不再出强化卡） */
    upgradeable() {
        const out = [];
        const all = this.actives.concat(this.passives);
        for (let i = 0; i < all.length; i++) {
            const inst = all[i];
            const row = this.world.cfg.get('skill', inst.id);
            if (inst.awake)
                continue;
            if (inst.level >= this.maxLevelOf(row))
                continue;
            out.push({ row, inst });
        }
        return out;
    }
    /** 满足觉醒条件的技能：主动 Lv5 + 对应被动 ≥1 层 + 未觉醒 */
    awakeReady() {
        const out = [];
        for (let i = 0; i < this.actives.length; i++) {
            const inst = this.actives[i];
            if (inst.awake || inst.level < 5)
                continue;
            const row = this.world.cfg.get('skill', inst.id);
            if (!row.awake || !row.awake.needs)
                continue;
            if (this.levelOf(row.awake.needs) < 1)
                continue;
            out.push({ row, inst });
        }
        return out;
    }
    /** 稀有度权重（GDD 06.1）：按已深入层数调整 */
    weight(rarity) {
        const n = Math.max(0, this.world.run.index - 1);
        if (rarity === 'common')
            return 58 - 3 * n;
        if (rarity === 'rare')
            return 27 + 2 * n;
        if (rarity === 'epic')
            return 12 + n;
        return 3 + 0.5 * n;
    }
    // ───────── 卡牌生成 ─────────
    /** 生成三选一卡牌（GDD 06.1 四条规则）。 */
    offer() {
        const w = this.world;
        const cards = [];
        const used = [];
        const up = this.upgradeable();
        const canA = this.actives.length < this.slots();
        const canP = this.passives.length < this.slots();
        if (up.length > 0)
            cards.push(this.upgradeCard(this.pickOne(up)));
        if (canA || canP)
            cards.push(this.newCard(this.pickNew(used, canA, canP)));
        for (let i = 0; i < cards.length; i++)
            used.push(cards[i].id);
        // 第 3 张：25% 觉醒，否则完全随机
        const ready = this.awakeReady();
        if (ready.length > 0 && w.rng.chance(0.25)) {
            cards.push(this.awakeCard(this.pickOne(ready)));
        }
        else {
            cards.push(this.randomCard(used, up.length > 0, canA || canP));
        }
        // 兜底：卡不满 3 张时用属性卡补齐（全部满级的情况）
        let guard = 0;
        while (cards.length < 3 && guard++ < 8) {
            const st = this.pickStat(used);
            if (!st)
                break;
            cards.push(st);
        }
        return cards;
    }
    pickOne(list) {
        return list[Math.floor(this.world.rng.next() * list.length) % list.length];
    }
    /** 按稀有度权重抽一个未拥有的技能 */
    pickNew(used, canA, canP) {
        const rows = this.world.cfg.table('skill');
        const pool = [];
        const weights = [];
        let total = 0;
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (r.kind === 'active' && !canA)
                continue;
            if (r.kind === 'passive' && !canP)
                continue;
            if (this.find(r.id))
                continue;
            if (used.indexOf(r.id) >= 0)
                continue;
            const wt = this.weight(r.rarity);
            pool.push(r);
            weights.push(wt);
            total += wt;
        }
        if (pool.length === 0)
            return rows[0];
        let roll = this.world.rng.next() * total;
        for (let i = 0; i < pool.length; i++) {
            roll -= weights[i];
            if (roll <= 0)
                return pool[i];
        }
        return pool[pool.length - 1];
    }
    /** 第 3 张：在「强化 / 新技能 / 属性」里随机挑一类，再抽具体卡 */
    randomCard(used, canUp, canNew) {
        const kinds = [];
        if (canUp)
            kinds.push('upgrade');
        if (canNew)
            kinds.push('new');
        kinds.push('stat');
        const kind = kinds[Math.floor(this.world.rng.next() * kinds.length) % kinds.length];
        if (kind === 'upgrade') {
            const up = this.upgradeable().filter((u) => used.indexOf(u.row.id) < 0);
            if (up.length > 0)
                return this.upgradeCard(this.pickOne(up));
        }
        if (kind === 'new') {
            return this.newCard(this.pickNew(used, this.actives.length < this.slots(), this.passives.length < this.slots()));
        }
        return this.pickStat(used) || this.newCard(this.pickNew(used, this.actives.length < this.slots(), this.passives.length < this.slots()));
    }
    pickStat(used) {
        const list = STAT_CARDS.filter((s) => used.indexOf('stat:' + s.id) < 0);
        if (list.length === 0)
            return null;
        const st = this.pickOne(list);
        return {
            kind: 'stat',
            id: 'stat:' + st.id,
            name: st.name,
            rarity: 'common',
            icon: '',
            text: st.text,
            tag: '属性',
            stat: st,
        };
    }
    newCard(row) {
        return {
            kind: 'new',
            id: row.id,
            name: row.name,
            rarity: row.rarity,
            icon: row.icon,
            text: row.desc,
            tag: row.kind === 'active' ? '新技能' : '新被动',
        };
    }
    upgradeCard(u) {
        const row = u.row;
        const lv = u.inst.level;
        if (row.kind === 'active' && row.levels) {
            const next = row.levels[Math.min(lv, row.levels.length - 1)];
            const cur = row.levels[Math.min(lv, row.levels.length) - 1];
            return {
                kind: 'upgrade',
                id: row.id,
                name: row.name,
                rarity: row.rarity,
                icon: row.icon,
                text: diffText(cur, next) || row.desc,
                tag: 'Lv' + lv + ' → Lv' + (lv + 1),
            };
        }
        return {
            kind: 'upgrade',
            id: row.id,
            name: row.name,
            rarity: row.rarity,
            icon: row.icon,
            text: row.desc,
            tag: lv + ' 层 → ' + (lv + 1) + ' 层',
        };
    }
    awakeCard(u) {
        const row = u.row;
        const aw = row.awake;
        return {
            kind: 'awake',
            id: row.id,
            name: aw.name,
            rarity: row.rarity,
            icon: aw.icon || row.icon,
            text: aw.desc,
            tag: '觉醒 · ' + row.name,
        };
    }
    // ───────── 生效 ─────────
    /** 应用一张卡（new / upgrade / awake / stat）。 */
    apply(card) {
        const w = this.world;
        if (card.kind === 'stat') {
            const p = w.player;
            if (p && card.stat)
                card.stat.apply(p);
            return;
        }
        const row = w.cfg.get('skill', card.id);
        if (card.kind === 'new') {
            const inst = {
                id: row.id,
                level: 1,
                awake: false,
                cd: 0.3,
                angle: 0,
                hitCd: [],
                timer: 0,
                fxBase: w.nextFxId(),
            };
            if (row.kind === 'active')
                this.actives.push(inst);
            else
                this.passives.push(inst);
            if (row.kind === 'passive')
                this.applyPassive(row, 1);
        }
        else if (card.kind === 'upgrade') {
            const inst = this.find(card.id);
            if (!inst)
                return;
            inst.level++;
            if (row.kind === 'passive')
                this.applyPassive(row, 1);
        }
        else if (card.kind === 'awake') {
            const inst = this.find(card.id);
            if (inst)
                inst.awake = true;
        }
        this.pushMods();
    }
    /** 被动每层效果：汇总类累加，即时类（生命 / 移速 / 暴击 / 翼能）直接改玩家。 */
    applyPassive(row, add) {
        const e = row.effect;
        const p = this.world.player;
        if (!e)
            return;
        if (e.dmgPct)
            this.dmgPct += e.dmgPct * add;
        if (e.cdrPct)
            this.cdrPct += e.cdrPct * add;
        if (e.radiusPct)
            this.radiusPct += e.radiusPct * add;
        if (e.pickupPct)
            this.pickupPct += e.pickupPct * add;
        if (e.coinPct)
            this.coinPct += e.coinPct * add;
        if (e.wingMaxAdd)
            this.wingMax += e.wingMaxAdd * add;
        if (!p)
            return;
        if (e.maxHpAdd) {
            p.maxHp += e.maxHpAdd * add;
            p.hp += e.maxHpAdd * add;
        }
        if (e.healFlat)
            p.hp = Math.min(p.maxHp, p.hp + e.healFlat * add);
        if (e.moveSpeedPct)
            p.moveSpeed *= Math.pow(1 + e.moveSpeedPct, add);
        if (e.critRateAdd)
            p.critRate += e.critRateAdd * add;
        if (e.critMultAdd)
            p.critMult += e.critMultAdd * add;
    }
    /** 把汇总加成同步到玩家实体（各 System 直接读实体）。 */
    pushMods() {
        const p = this.world.player;
        if (!p)
            return;
        p.dmgPct = this.dmgPct;
        p.cdrPct = this.cdrPct;
        p.radiusPct = this.radiusPct;
        p.pickupPct = this.pickupPct;
        p.wingMax = this.wingMax;
    }
    /** 刷新：还有免费次数才返回新卡组，否则 null。 */
    refresh() {
        if (this.refreshesLeft <= 0)
            return null;
        this.refreshesLeft--;
        return this.offer();
    }
    /** HUD 用：已拥有技能的紧凑列表 */
    list() {
        const out = [];
        const all = this.actives.concat(this.passives);
        for (let i = 0; i < all.length; i++) {
            const inst = all[i];
            const row = this.world.cfg.get('skill', inst.id);
            out.push({
                id: inst.id,
                icon: inst.awake && row.awake && row.awake.icon ? row.awake.icon : row.icon,
                level: inst.level,
                max: this.maxLevelOf(row),
                awake: inst.awake,
                kind: row.kind,
            });
        }
        return out;
    }
}
exports.RunSkills = RunSkills;
