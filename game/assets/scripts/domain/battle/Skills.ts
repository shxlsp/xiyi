// 局内成长：技能槽位、等级、三选一卡牌生成与生效（GDD 06.1 / 06.2 / 06.5 / 06.7）。
//
// 三选一规则（GDD 06.1）：
//   ① 有可强化技能 → 至少 1 张强化卡
//   ② 主动 / 被动槽未满 → 至少 1 张新技能卡
//   ③ 第 3 张完全随机（强化 / 新技能 / 属性卡）
//   ④ 满足觉醒条件时，第 3 张 25% 概率替换为觉醒卡
// 稀有度权重随层数变化：普通 58−3n / 稀有 27+2n / 史诗 12+n / 传说 3+0.5n（n = 已深入层数 −1）。
//
// 技能池口径（第四包过滤接口）：pool = initial | gacha（GDD 06.9 的 10 + 16 划分）。
// 传入已解锁技能 id 集合时（World options.unlockedSkillIds / setUnlocked），
// initial 池恒可用，gacha 池只有已解锁的才进三选一（含稀有度保底池）；
// 不传（null）时保持旧口径全部 26 个进池——无头模拟与抽奖未落地版本兼容。
// 注意初始池缺潮汐律动 / 锐羽 / 广域 / 丰羽，未解锁时对应觉醒不可达，属预期。
import type { SkillParams, SkillRarity, SkillRow } from '../../data/tables';
import type { Entity } from './Entity';
import type { World } from './World';

export type CardKind = 'new' | 'upgrade' | 'awake' | 'stat';

/** 属性卡（GDD 06.2）：无槽位限制，普通品质 */
export interface StatCard {
    id: string;
    name: string;
    text: string;
    apply: (p: Entity) => void;
}

export interface SkillCard {
    kind: CardKind;
    /** 技能 id；属性卡为 'stat:xxx' */
    id: string;
    name: string;
    rarity: SkillRarity;
    /** 卡片图标资源键 */
    icon: string;
    /** 主文案：技能描述 / 强化差值 / 觉醒质变 / 属性说明 */
    text: string;
    /** 角标：新技能 / Lv2 → Lv3 / 觉醒 / 属性 */
    tag: string;
    stat?: StatCard;
}

export interface SkillInstance {
    id: string;
    /** 主动 1~5；被动 = 层数 */
    level: number;
    awake: boolean;
    /** 距离下次释放的剩余时间（秒） */
    cd: number;
    /** 环绕角度等技能私有状态 */
    angle: number;
    /** 同一敌人再次命中的冷却 */
    hitCd: { id: number; t: number }[];
    /** 技能私有计时 */
    timer: number;
    /** 表现层用的稳定 id 基址（环绕物 / 召唤物按它派生 id） */
    fxBase: number;
}

/** 槽位随角色等级解锁：开局 2 槽，4 / 8 / 13 / 18 级各 +1，上限 6（GDD 06.2） */
const SLOT_LEVELS = [4, 8, 13, 18];
const MAX_SLOTS = 6;

/** 每局免费刷新次数（GDD 06.7） */
const FREE_REFRESH = 2;
/** 跳过获得的局内潮币 */
export const SKIP_COINS = 15;

const STAT_CARDS: StatCard[] = [
    { id: 'atk', name: '潮涌之力', text: '攻击 +5%', apply: (p) => { p.atk *= 1.05; } },
    { id: 'hp', name: '潮甲加固', text: '最大生命 +20', apply: (p) => { p.maxHp += 20; p.hp += 20; } },
    { id: 'spd', name: '顺流', text: '移动速度 +4%', apply: (p) => { p.moveSpeed *= 1.04; } },
    { id: 'armor', name: '鳞片', text: '护甲 +1', apply: (p) => { p.armor += 1; p.baseArmor += 1; } },
];

/** 参数名 → [中文标签, 单位] */
const PARAM_LABEL: { [k: string]: [string, 'pct' | 'num' | 'px' | 'sec' | 'deg' | 'flag'] } = {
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

function fmt (v: any, unit: string): string {
    if (unit === 'flag') return v ? '是' : '否';
    if (unit === 'pct') return Math.round(v * 100) + '%';
    if (unit === 'px') return v + 'px';
    if (unit === 'sec') return v + 's';
    if (unit === 'deg') return v + '°';
    return String(v);
}

/** 两级参数的差值文案（强化卡用）。 */
export function diffText (a: SkillParams, b: SkillParams): string {
    const parts: string[] = [];
    const keys = Object.keys(PARAM_LABEL);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const av = (a as any)[k];
        const bv = (b as any)[k];
        if (bv === undefined) continue;
        if (av === bv) continue;
        const lab = PARAM_LABEL[k];
        parts.push(lab[0] + ' ' + (av === undefined ? fmt(bv, lab[1]) : fmt(av, lab[1]) + ' → ' + fmt(bv, lab[1])));
    }
    return parts.slice(0, 4).join('\n');
}

/** 取某个技能实例当前生效的参数（当前等级 + 觉醒覆盖）。 */
export function paramsOf (row: SkillRow, inst: SkillInstance): SkillParams {
    const levels = row.levels || [];
    const base = levels[Math.min(inst.level, levels.length) - 1] || {};
    if (inst.awake && row.awake && row.awake.params) {
        const merged: any = {};
        const bk = Object.keys(base);
        for (let i = 0; i < bk.length; i++) merged[bk[i]] = (base as any)[bk[i]];
        const ak = Object.keys(row.awake.params);
        for (let i = 0; i < ak.length; i++) merged[ak[i]] = (row.awake.params as any)[ak[i]];
        return merged;
    }
    return base;
}

export class RunSkills {
    readonly actives: SkillInstance[] = [];
    readonly passives: SkillInstance[] = [];

    /** 剩余免费刷新次数 */
    refreshesLeft = FREE_REFRESH;
    /** 回声潮要复制的「最近一次释放的主动技能」 */
    lastCast: { id: string; level: number; awake: boolean } | null = null;

    // 被动汇总（每层累加）
    dmgPct = 0;
    cdrPct = 0;
    radiusPct = 0;
    pickupPct = 0;
    coinPct = 0;
    wingMax = 0;
    /** 翼能充能速率加成（被动「潮汐律动」等） */
    wingChargePct = 0;

    private world: World;

    /** 已解锁技能 id 集合；null = 不过滤（全进池，无头模拟兼容） */
    private unlocked: Set<string> | null = null;

    constructor (world: World) {
        this.world = world;
    }

    /**
     * 设置已解锁技能集合（第四包）：传数组或 Set 均可，内部复制一份；
     * 传 null 恢复全进池。已拥有的技能不受影响（强化 / 觉醒照常出卡）。
     */
    setUnlocked (ids: string[] | Set<string> | null): void {
        if (ids === null) {
            this.unlocked = null;
            return;
        }
        const set = new Set<string>();
        if (Array.isArray(ids)) {
            for (let i = 0; i < ids.length; i++) set.add(ids[i]);
        } else {
            ids.forEach((id) => { set.add(id); });
        }
        this.unlocked = set;
    }

    /** 该技能是否可进三选一新技能池：initial 恒可用，gacha 需已解锁（未设过滤时全可用）。 */
    isAvailable (row: SkillRow): boolean {
        if (this.unlocked === null) return true;
        if (row.pool === 'initial') return true;
        return this.unlocked.has(row.id);
    }

    // ───────── 查询 ─────────

    /** 当前等级下的槽位数（主动 / 被动同节奏） */
    slots (): number {
        const lv = this.world.stats.level;
        let n = 2;
        for (let i = 0; i < SLOT_LEVELS.length; i++) {
            if (lv >= SLOT_LEVELS[i]) n++;
        }
        return n > MAX_SLOTS ? MAX_SLOTS : n;
    }

    find (id: string): SkillInstance | null {
        for (let i = 0; i < this.actives.length; i++) if (this.actives[i].id === id) return this.actives[i];
        for (let i = 0; i < this.passives.length; i++) if (this.passives[i].id === id) return this.passives[i];
        return null;
    }

    levelOf (id: string): number {
        const inst = this.find(id);
        return inst ? inst.level : 0;
    }

    private maxLevelOf (row: SkillRow): number {
        return row.kind === 'active' ? 5 : (row.maxLevel || 1);
    }

    /** 可强化的已拥有技能（觉醒后不再出强化卡） */
    private upgradeable (): { row: SkillRow; inst: SkillInstance }[] {
        const out: { row: SkillRow; inst: SkillInstance }[] = [];
        const all = this.actives.concat(this.passives);
        for (let i = 0; i < all.length; i++) {
            const inst = all[i];
            const row = this.world.cfg.get<SkillRow>('skill', inst.id);
            if (inst.awake) continue;
            if (inst.level >= this.maxLevelOf(row)) continue;
            out.push({ row, inst });
        }
        return out;
    }

    /** 满足觉醒条件的技能：主动 Lv5 + 对应被动 ≥1 层 + 未觉醒 */
    private awakeReady (): { row: SkillRow; inst: SkillInstance }[] {
        const out: { row: SkillRow; inst: SkillInstance }[] = [];
        for (let i = 0; i < this.actives.length; i++) {
            const inst = this.actives[i];
            if (inst.awake || inst.level < 5) continue;
            const row = this.world.cfg.get<SkillRow>('skill', inst.id);
            if (!row.awake || !row.awake.needs) continue;
            if (this.levelOf(row.awake.needs) < 1) continue;
            out.push({ row, inst });
        }
        return out;
    }

    /** 稀有度权重（GDD 06.1）：按已深入层数调整 */
    private weight (rarity: SkillRarity): number {
        const n = Math.max(0, this.world.run.index - 1);
        if (rarity === 'common') return 58 - 3 * n;
        if (rarity === 'rare') return 27 + 2 * n;
        if (rarity === 'epic') return 12 + n;
        return 3 + 0.5 * n;
    }

    // ───────── 卡牌生成 ─────────

    /**
     * 生成三选一卡牌（GDD 06.1 四条规则）。
     * minRarity 非空时保底至少一张达到该稀有度（潮孽 / 潮主掉落「稀有以上卡」，GDD 7.3）；
     * 属性卡恒为 common，不算保底。池里没有可用高稀有卡时保持原卡组（全满级兜底）。
     */
    offer (minRarity?: SkillRarity | null): SkillCard[] {
        const w = this.world;
        const cards: SkillCard[] = [];
        const used: string[] = [];
        const up = this.upgradeable();
        const canA = this.actives.length < this.slots();
        const canP = this.passives.length < this.slots();

        if (up.length > 0) cards.push(this.upgradeCard(this.pickOne(up)));
        // 槽未满且池里确有可用新技能才出新技能卡（过滤后初始池可能抽空，第四包）
        const firstNew = (canA || canP) ? this.pickNew(used, canA, canP) : null;
        if (firstNew) cards.push(this.newCard(firstNew));
        for (let i = 0; i < cards.length; i++) used.push(cards[i].id);

        // 第 3 张：25% 觉醒，否则完全随机
        const ready = this.awakeReady();
        if (ready.length > 0 && w.rng.chance(0.25)) {
            cards.push(this.awakeCard(this.pickOne(ready)));
        } else {
            cards.push(this.randomCard(used, up.length > 0, canA || canP));
        }

        // 兜底：卡不满 3 张时用属性卡补齐（全部满级的情况）
        let guard = 0;
        while (cards.length < 3 && guard++ < 8) {
            const st = this.pickStat(used);
            if (!st) break;
            cards.push(st);
        }

        if (minRarity) this.guaranteeRarity(cards, minRarity, canA, canP);
        return cards;
    }

    /** 保底：卡组里没有达到 minRarity 的卡时，把最后一张非觉醒卡换成高稀有卡。 */
    private guaranteeRarity (cards: SkillCard[], minRarity: SkillRarity, canA: boolean, canP: boolean): void {
        const rank = (r: SkillRarity): number =>
            r === 'legend' ? 3 : (r === 'epic' ? 2 : (r === 'rare' ? 1 : 0));
        const need = rank(minRarity);
        for (let i = 0; i < cards.length; i++) {
            if (cards[i].kind !== 'stat' && rank(cards[i].rarity) >= need) return;
        }
        // 候选：未拥有的高稀有新技能 + 已拥有的高稀有可强化技能
        const used: string[] = [];
        for (let i = 0; i < cards.length; i++) used.push(cards[i].id);
        const pool: SkillCard[] = [];
        const rows = this.world.cfg.table<SkillRow>('skill');
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (rank(r.rarity) < need) continue;
            if (used.indexOf(r.id) >= 0) continue;
            if (this.find(r.id)) continue;
            if (!this.isAvailable(r)) continue;
            if (r.kind === 'active' && !canA) continue;
            if (r.kind === 'passive' && !canP) continue;
            pool.push(this.newCard(r));
        }
        const up = this.upgradeable();
        for (let i = 0; i < up.length; i++) {
            if (rank(up[i].row.rarity) < need) continue;
            if (used.indexOf(up[i].row.id) >= 0) continue;
            pool.push(this.upgradeCard(up[i]));
        }
        if (pool.length === 0) return; // 无可用高稀有卡：保持原卡组
        const card = this.pickOne(pool);
        // 替换最后一张非觉醒卡；全是觉醒卡（不可能）则追加替换第 0 张
        let idx = cards.length - 1;
        while (idx > 0 && cards[idx].kind === 'awake') idx--;
        cards[idx] = card;
    }

    private pickOne<T> (list: T[]): T {
        return list[Math.floor(this.world.rng.next() * list.length) % list.length];
    }

    /** 按稀有度权重抽一个未拥有且已解锁可用的技能；池空返回 null（调用方用属性卡兜底） */
    private pickNew (used: string[], canA: boolean, canP: boolean): SkillRow | null {
        const rows = this.world.cfg.table<SkillRow>('skill');
        const pool: SkillRow[] = [];
        const weights: number[] = [];
        let total = 0;
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (r.kind === 'active' && !canA) continue;
            if (r.kind === 'passive' && !canP) continue;
            if (this.find(r.id)) continue;
            if (!this.isAvailable(r)) continue;
            if (used.indexOf(r.id) >= 0) continue;
            const wt = this.weight(r.rarity);
            pool.push(r);
            weights.push(wt);
            total += wt;
        }
        if (pool.length === 0) return null;
        let roll = this.world.rng.next() * total;
        for (let i = 0; i < pool.length; i++) {
            roll -= weights[i];
            if (roll <= 0) return pool[i];
        }
        return pool[pool.length - 1];
    }

    /** 第 3 张：在「强化 / 新技能 / 属性」里随机挑一类，再抽具体卡 */
    private randomCard (used: string[], canUp: boolean, canNew: boolean): SkillCard {
        const kinds: string[] = [];
        if (canUp) kinds.push('upgrade');
        if (canNew) kinds.push('new');
        kinds.push('stat');
        const kind = kinds[Math.floor(this.world.rng.next() * kinds.length) % kinds.length];
        if (kind === 'upgrade') {
            const up = this.upgradeable().filter((u) => used.indexOf(u.row.id) < 0);
            if (up.length > 0) return this.upgradeCard(this.pickOne(up));
        }
        if (kind === 'new') {
            const row = this.pickNew(used, this.actives.length < this.slots(), this.passives.length < this.slots());
            if (row) return this.newCard(row);
        }
        const stat = this.pickStat(used);
        if (stat) return stat;
        const row = this.pickNew(used, this.actives.length < this.slots(), this.passives.length < this.slots());
        if (row) return this.newCard(row);
        // 属性卡与新技能都抽空（极端满配）：重复一张属性卡兜底，保证恒 3 张
        const fallback = STAT_CARDS[0];
        return {
            kind: 'stat', id: 'stat:' + fallback.id, name: fallback.name,
            rarity: 'common', icon: '', text: fallback.text, tag: '属性', stat: fallback,
        };
    }

    private pickStat (used: string[]): SkillCard | null {
        const list = STAT_CARDS.filter((s) => used.indexOf('stat:' + s.id) < 0);
        if (list.length === 0) return null;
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

    private newCard (row: SkillRow): SkillCard {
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

    private upgradeCard (u: { row: SkillRow; inst: SkillInstance }): SkillCard {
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

    private awakeCard (u: { row: SkillRow; inst: SkillInstance }): SkillCard {
        const row = u.row;
        const aw = row.awake!;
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
    apply (card: SkillCard): void {
        const w = this.world;
        if (card.kind === 'stat') {
            const p = w.player;
            if (p && card.stat) card.stat.apply(p);
            return;
        }
        const row = w.cfg.get<SkillRow>('skill', card.id);
        if (card.kind === 'new') {
            const inst: SkillInstance = {
                id: row.id,
                level: 1,
                awake: false,
                cd: 0.3,
                angle: 0,
                hitCd: [],
                timer: 0,
                fxBase: w.nextFxId(),
            };
            if (row.kind === 'active') this.actives.push(inst);
            else this.passives.push(inst);
            if (row.kind === 'passive') this.applyPassive(row, 1);
        } else if (card.kind === 'upgrade') {
            const inst = this.find(card.id);
            if (!inst) return;
            inst.level++;
            if (row.kind === 'passive') this.applyPassive(row, 1);
        } else if (card.kind === 'awake') {
            const inst = this.find(card.id);
            if (inst) inst.awake = true;
        }
        this.pushMods();
    }

    /** 被动每层效果：汇总类累加，即时类（生命 / 移速 / 暴击 / 翼能）直接改玩家。 */
    private applyPassive (row: SkillRow, add: number): void {
        const e = row.effect;
        const p = this.world.player;
        if (!e) return;
        if (e.dmgPct) this.dmgPct += e.dmgPct * add;
        if (e.cdrPct) this.cdrPct += e.cdrPct * add;
        if (e.radiusPct) this.radiusPct += e.radiusPct * add;
        if (e.pickupPct) this.pickupPct += e.pickupPct * add;
        if (e.coinPct) this.coinPct += e.coinPct * add;
        if (e.wingMaxAdd) this.wingMax += e.wingMaxAdd * add;
        if (e.wingChargePct) this.wingChargePct += e.wingChargePct * add;
        if (!p) return;
        if (e.maxHpAdd) {
            p.maxHp += e.maxHpAdd * add;
            p.hp += e.maxHpAdd * add;
        }
        if (e.healFlat) p.hp = Math.min(p.maxHp, p.hp + e.healFlat * add);
        if (e.moveSpeedPct) p.moveSpeed *= Math.pow(1 + e.moveSpeedPct, add);
        if (e.critRateAdd) p.critRate += e.critRateAdd * add;
        if (e.critMultAdd) p.critMult += e.critMultAdd * add;
    }

    /** 把汇总加成同步到玩家实体（各 System 直接读实体）。 */
    pushMods (): void {
        const p = this.world.player;
        if (!p) return;
        p.dmgPct = this.dmgPct;
        p.cdrPct = this.cdrPct;
        p.radiusPct = this.radiusPct;
        p.pickupPct = this.pickupPct;
        p.wingMax = this.wingMax;
    }

    /** 刷新：还有免费次数才返回新卡组，否则 null。保底稀有度随卡组保留。 */
    refresh (minRarity?: SkillRarity | null): SkillCard[] | null {
        if (this.refreshesLeft <= 0) return null;
        this.refreshesLeft--;
        return this.offer(minRarity);
    }

    /** HUD 用：已拥有技能的紧凑列表 */
    list (): { id: string; icon: string; level: number; max: number; awake: boolean; kind: string }[] {
        const out: { id: string; icon: string; level: number; max: number; awake: boolean; kind: string }[] = [];
        const all = this.actives.concat(this.passives);
        for (let i = 0; i < all.length; i++) {
            const inst = all[i];
            const row = this.world.cfg.get<SkillRow>('skill', inst.id);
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
