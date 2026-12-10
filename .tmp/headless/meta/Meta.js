"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Meta = exports.CURRENCY_NAME = void 0;
const Save_1 = require("./Save");
/** 币种 → 存档字段 */
const FIELD = {
    chaobi: 'coins',
    xiyu: 'xiyu',
    chaosha: 'sand',
    jinengcanye: 'pages',
    chaojing: 'crystal',
    choujiangquan: 'tickets',
};
exports.CURRENCY_NAME = {
    chaobi: '潮币',
    xiyu: '汐羽',
    chaosha: '潮砂',
    jinengcanye: '技能残页',
    chaojing: '潮晶',
    choujiangquan: '抽奖券',
};
class Meta {
    constructor(cfg, store) {
        this.cfg = cfg;
        this.store = store;
        this.data = (0, Save_1.loadSave)(store);
    }
    save() {
        (0, Save_1.writeSave)(this.store, this.data);
    }
    /** 跨天重置每日兑换额度。today 形如 '2026-12-10'，由调用方按本地时区算。 */
    rollDaily(today) {
        if (this.data.daily.date === today)
            return false;
        this.data.daily.date = today;
        this.data.daily.exchange = {};
        this.save();
        return true;
    }
    // ───────── 货币 ─────────
    currency(id) {
        return this.data[FIELD[id]];
    }
    addCurrency(id, n) {
        const f = FIELD[id];
        this.data[f] = this.data[f] + n;
    }
    // ───────── 天赋（GDD 11.1）─────────
    talentLevel(id) {
        return this.data.talents[id] || 0;
    }
    /** 下一级花费；已满级返回 null。 */
    talentNextCost(id) {
        const row = this.cfg.find('talent', id);
        if (!row)
            return null;
        const lv = this.talentLevel(id);
        if (lv >= row.maxLevel)
            return null;
        return row.costs[lv];
    }
    buyTalent(id) {
        const row = this.cfg.find('talent', id);
        if (!row)
            return { ok: false, reason: '没有这个天赋' };
        const cost = this.talentNextCost(id);
        if (cost === null)
            return { ok: false, reason: '已满级' };
        if (this.data.coins < cost)
            return { ok: false, reason: `潮币不足（需要 ${cost}）` };
        this.data.coins -= cost;
        this.data.talents[id] = this.talentLevel(id) + 1;
        this.save();
        return { ok: true };
    }
    /** 天赋折算成本局加成。领域层只认这些数字。 */
    runMods() {
        const m = {};
        for (const id in this.data.talents) {
            const row = this.cfg.find('talent', id);
            if (!row)
                continue;
            const lv = this.data.talents[id];
            const e = row.effect;
            if (e.atkAdd)
                m.atkAdd = (m.atkAdd || 0) + e.atkAdd * lv;
            if (e.maxHpAdd)
                m.maxHpAdd = (m.maxHpAdd || 0) + e.maxHpAdd * lv;
            if (e.moveSpeedPct)
                m.moveSpeedPct = (m.moveSpeedPct || 0) + e.moveSpeedPct * lv;
            if (e.critRateAdd)
                m.critRateAdd = (m.critRateAdd || 0) + e.critRateAdd * lv;
            if (e.armorAdd)
                m.armorAdd = (m.armorAdd || 0) + e.armorAdd * lv;
            if (e.xpPct)
                m.xpPct = (m.xpPct || 0) + e.xpPct * lv;
            if (e.coinPct)
                m.coinPct = (m.coinPct || 0) + e.coinPct * lv;
        }
        return m;
    }
    // ───────── 兑换（GDD 12.1）─────────
    /** 今日已获得（按 to 币种计） */
    exchangeGot(id) {
        return this.data.daily.exchange[id] || 0;
    }
    exchangeLeft(id) {
        const row = this.cfg.find('shop', id);
        if (!row)
            return 0;
        return Math.max(0, row.dailyCap - this.exchangeGot(id));
    }
    exchange(id) {
        const row = this.cfg.find('shop', id);
        if (!row)
            return { ok: false, reason: '没有这个兑换项' };
        const left = this.exchangeLeft(id);
        if (left < row.toAmount)
            return { ok: false, reason: `今日额度已用完（上限 ${row.dailyCap}）` };
        if (this.currency(row.from) < row.fromAmount) {
            return { ok: false, reason: `${exports.CURRENCY_NAME[row.from]}不足（需要 ${row.fromAmount}）` };
        }
        this.addCurrency(row.from, -row.fromAmount);
        this.addCurrency(row.to, row.toAmount);
        this.data.daily.exchange[id] = this.exchangeGot(id) + row.toAmount;
        this.save();
        return { ok: true };
    }
    // ───────── 解锁 ─────────
    unlockMet(u) {
        if (u.type === 'default')
            return true;
        if (u.type === 'clear')
            return this.data.cleared >= (u.layer || 1);
        if (u.type === 'achievement') {
            if (this.data.achievements.indexOf(u.achievement || '') < 0)
                return false;
            return !u.kills || this.data.totalKills >= u.kills;
        }
        // paid：只能靠买
        return this.data.owned.indexOf('__never__') >= 0;
    }
    /** 给玩家看的解锁条件文案 */
    unlockText(u) {
        if (u.type === 'default')
            return '初始可用';
        if (u.type === 'clear')
            return `通关第 ${u.layer} 层`;
        if (u.type === 'achievement') {
            const a = this.cfg.find('achievement', u.achievement || '');
            const base = `成就「${a ? a.name : u.achievement}」`;
            return u.kills ? `${base} + 累计击杀 ${u.kills}` : base;
        }
        return `${u.price} ${exports.CURRENCY_NAME[u.currency || 'chaojing']}`;
    }
    /** 给卡片用的短文案（放得进 200px 宽的格子） */
    unlockShort(u) {
        if (u.type === 'default')
            return '';
        if (u.type === 'clear')
            return `通关第 ${u.layer} 层`;
        if (u.type === 'achievement') {
            const a = this.cfg.find('achievement', u.achievement || '');
            const base = a ? a.name : (u.achievement || '');
            return u.kills ? `${base} + 击杀 ${u.kills}` : base;
        }
        return `${u.price} ${exports.CURRENCY_NAME[u.currency || 'chaojing']}`;
    }
    ownsCharacter(row) {
        if (row.unlock.type === 'default')
            return true;
        if (row.unlock.type === 'paid')
            return this.data.owned.indexOf(row.id) >= 0;
        return this.unlockMet(row.unlock);
    }
    /** 付费角色：扣潮晶并写入存档。 */
    buyCharacter(id) {
        const row = this.cfg.find('player', id);
        if (!row)
            return { ok: false, reason: '没有这个角色' };
        if (this.ownsCharacter(row))
            return { ok: false, reason: '已经拥有' };
        const u = row.unlock;
        if (u.type !== 'paid')
            return { ok: false, reason: `未达成：${this.unlockText(u)}` };
        const cur = u.currency || 'chaojing';
        const price = u.price || 0;
        if (this.currency(cur) < price)
            return { ok: false, reason: `${exports.CURRENCY_NAME[cur]}不足（需要 ${price}）` };
        this.addCurrency(cur, -price);
        this.data.owned.push(id);
        this.save();
        return { ok: true };
    }
    isLayerUnlocked(row) {
        return this.unlockMet(row.unlock);
    }
    /** 选中出战角色（必须已拥有），写入存档。 */
    selectChar(id) {
        const row = this.cfg.find('player', id);
        if (!row)
            return { ok: false, reason: '没有这个角色' };
        if (!this.ownsCharacter(row))
            return { ok: false, reason: `未解锁：${this.unlockText(row.unlock)}` };
        this.data.selectedChar = id;
        this.save();
        return { ok: true };
    }
    /** 选中关卡（必须已解锁），写入存档。 */
    selectLayer(id) {
        const row = this.cfg.find('run', id);
        if (!row)
            return { ok: false, reason: '没有这个关卡' };
        if (!this.isLayerUnlocked(row))
            return { ok: false, reason: `未解锁：${this.unlockText(row.unlock)}` };
        this.data.selectedLayer = id;
        this.save();
        return { ok: true };
    }
    /** 当前选中的角色 / 关卡行（存档被改坏时回落到第一行，保证界面不崩）。 */
    selectedCharRow() {
        const row = this.cfg.find('player', this.data.selectedChar);
        if (row && this.ownsCharacter(row))
            return row;
        return this.cfg.table('player')[0];
    }
    selectedLayerRow() {
        const row = this.cfg.find('run', this.data.selectedLayer);
        if (row && this.isLayerUnlocked(row))
            return row;
        return this.cfg.table('run')[0];
    }
    /** 当前已拥有的角色 id 列表（界面与结算对比用） */
    ownedCharacters() {
        const out = [];
        const rows = this.cfg.table('player');
        for (let i = 0; i < rows.length; i++) {
            if (this.ownsCharacter(rows[i]))
                out.push(rows[i].id);
        }
        return out;
    }
    // ───────── 结算 ─────────
    /**
     * 一局结束入账。奖励口径来自 run.reward：击杀潮币 + 通关潮币 / 汐羽，
     * 潮币再乘天赋「拾贝」。首次通关会顺带判定成就（成就奖励潮晶）。
     */
    settle(run, input) {
        const before = this.ownedCharacters();
        const r = run.reward;
        let coins = input.kills * r.killCoins + (input.bonusCoins || 0);
        let xiyu = 0;
        if (input.cleared) {
            coins += r.clearCoins;
            xiyu += r.clearXiyu;
        }
        coins = Math.round(coins * (1 + (this.runMods().coinPct || 0) + (input.bonusCoinPct || 0)));
        this.data.coins += coins;
        this.data.xiyu += xiyu;
        this.data.totalKills += input.kills;
        this.data.runs++;
        const firstClear = input.cleared && run.index > this.data.cleared;
        if (firstClear)
            this.data.cleared = run.index;
        const achievements = [];
        let crystal = 0;
        const list = this.cfg.table('achievement');
        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            if (this.data.achievements.indexOf(a.id) >= 0)
                continue;
            // endlessWaves：无尽模式未接入，暂不判定
            if (a.cond.type === 'clear' && input.cleared && run.index >= a.cond.layer) {
                this.data.achievements.push(a.id);
                crystal += a.rewardCrystal;
                achievements.push(a.id);
            }
        }
        this.data.crystal += crystal;
        const after = this.ownedCharacters();
        const characters = [];
        for (let i = 0; i < after.length; i++) {
            if (before.indexOf(after[i]) < 0)
                characters.push(after[i]);
        }
        this.save();
        return {
            cleared: input.cleared,
            coins,
            xiyu,
            crystal,
            firstClear,
            achievements,
            characters,
        };
    }
}
exports.Meta = Meta;
