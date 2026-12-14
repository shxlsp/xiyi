// 局外成长（工作流 C）：天赋 / 兑换 / 角色解锁 / 关卡解锁 / 结算入账。
//
// 零 cc 依赖：配置走 ConfigManager，存储走 KV 接口，所以整套逻辑能在 Node 里单测。
// 表现层只调这里的接口，不自己算钱、不自己判断解锁。
import { ConfigManager } from '../data/ConfigManager';
import { AchievementRow, CurrencyId, DailyRow, PlayerRow, RunRow, ShopRow, SkillRow, TalentRow, UnlockCond } from '../data/tables';
import { RunMods } from '../domain/battle/World';
import { defaultSave, defaultSettings, KV, loadSave, SaveData, Settings, writeSave } from './Save';

export interface OpResult {
    ok: boolean;
    /** 失败原因（直接展示给玩家） */
    reason?: string;
}

export interface SettleInput {
    kills: number;
    cleared: boolean;
    time: number;
    /** 局内额外潮币（三选一跳过奖励等） */
    bonusCoins?: number;
    /** 局内潮币加成（被动「拾贝」每层 +20%） */
    bonusCoinPct?: number;
}

export interface SettleResult {
    cleared: boolean;
    /** 本局入账 */
    coins: number;
    xiyu: number;
    crystal: number;
    /** 是否首次通关该层 */
    firstClear: boolean;
    /** 本局新达成的成就 id */
    achievements: string[];
    /** 本局新解锁的角色 id */
    characters: string[];
}

/** 币种 → 存档字段 */
const FIELD: { [k in CurrencyId]: 'coins' | 'xiyu' | 'sand' | 'pages' | 'crystal' | 'tickets' } = {
    chaobi: 'coins',
    xiyu: 'xiyu',
    chaosha: 'sand',
    jinengcanye: 'pages',
    chaojing: 'crystal',
    choujiangquan: 'tickets',
};

/**
 * 羽匣抽奖数值（第四包）。
 * ⚠️ 待配置表化：先集中成常量，数值定版后挪进配置表（新增 gacha 表或 core.gacha），
 *    界面与逻辑只读这里，挪表时只改取值来源。
 * 红线：只消耗游戏内产出货币（抽奖券 / 汐羽），不接付费、不出现充值入口。
 */
export const GACHA = {
    /** 单抽消耗：1 张抽奖券，或等价汐羽（优先扣券，不足部分按汐羽折算） */
    ticketPerDraw: 1,
    xiyuPerDraw: 3,
    /** 十连按 9 抽计价（九折），同样优先扣券、余数折汐羽 */
    tenCostUnits: 9,
    /** 保底：连续 pity 抽没出新技能时，第 pity 抽必出未解锁技能 */
    pity: 10,
    /** 非保底时每抽解锁一个新技能的概率（没解锁则给补偿） */
    unlockChance: 0.5,
    /** 没抽出新技能的补偿：技能残页 */
    compPages: 2,
    /** 全部技能已解锁后再抽的补偿：技能残页 */
    fullCompPages: 5,
    /** 新技能按稀有度加权随机（在未解锁集合内归一） */
    rarityWeight: { common: 40, rare: 30, epic: 20, legend: 10 } as { [rarity: string]: number },
};

export interface GachaItem {
    /** 本抽解锁的技能 id；null = 没出新技能，给补偿 */
    skillId: string | null;
    /** 是否靠保底出（界面可标「保底」） */
    pity: boolean;
    /** 本抽补偿的技能残页数（出新技能时为 0） */
    compPages: number;
}

export interface GachaResult {
    ok: boolean;
    reason?: string;
    items: GachaItem[];
    costTickets: number;
    costXiyu: number;
}

export const CURRENCY_NAME: { [k in CurrencyId]: string } = {
    chaobi: '潮币',
    xiyu: '汐羽',
    chaosha: '潮砂',
    jinengcanye: '技能残页',
    chaojing: '潮晶',
    choujiangquan: '抽奖券',
};

/** 最小埋点落盘键（与存档分开存，不进 SaveData 版本迁移） */
export const ANALYTICS_KEY = 'xiyi_analytics_v1';
/** 本地保留最近多少局埋点 */
export const ANALYTICS_CAP = 50;

export class Meta {
    readonly cfg: ConfigManager;
    readonly store: KV;
    readonly data: SaveData;

    constructor (cfg: ConfigManager, store: KV) {
        this.cfg = cfg;
        this.store = store;
        this.data = loadSave(store);
    }

    save (): void {
        writeSave(this.store, this.data);
    }

    /** 跨天重置每日兑换额度。today 形如 '2026-12-10'，由调用方按本地时区算。 */
    rollDaily (today: string): boolean {
        if (this.data.daily.date === today) return false;
        this.data.daily.date = today;
        this.data.daily.exchange = {};
        this.data.daily.tasks = { runs: 0, kills: 0, clears: 0 };
        this.data.daily.claimed = [];
        this.save();
        return true;
    }

    // ───────── 货币 ─────────

    currency (id: CurrencyId): number {
        return this.data[FIELD[id]] as number;
    }

    private addCurrency (id: CurrencyId, n: number): void {
        const f = FIELD[id];
        (this.data as any)[f] = (this.data[f] as number) + n;
    }

    // ───────── 每日任务（第六包）─────────

    /** 每日任务当日进度（封顶 target 展示由界面做，这里给原始累计） */
    dailyProgress (row: DailyRow): number {
        return this.data.daily.tasks[row.metric] || 0;
    }

    dailyClaimed (id: string): boolean {
        return this.data.daily.claimed.indexOf(id) >= 0;
    }

    /** 领取每日任务奖励：达成且未领才发，只发游戏内货币。 */
    claimDaily (id: string): OpResult {
        const row = this.cfg.find<DailyRow>('daily', id);
        if (!row) return { ok: false, reason: '没有这个任务' };
        if (this.dailyClaimed(id)) return { ok: false, reason: '今日已领取' };
        if (this.dailyProgress(row) < row.target) return { ok: false, reason: '任务未达成' };
        this.addCurrency(row.reward.currency, row.reward.amount);
        this.data.daily.claimed.push(id);
        this.save();
        return { ok: true };
    }

    /** 成就是否已达成 */
    achievementDone (id: string): boolean {
        return this.data.achievements.indexOf(id) >= 0;
    }

    // ───────── 天赋（GDD 11.1）─────────

    talentLevel (id: string): number {
        return this.data.talents[id] || 0;
    }

    /** 下一级花费；已满级返回 null。 */
    talentNextCost (id: string): number | null {
        const row = this.cfg.find<TalentRow>('talent', id);
        if (!row) return null;
        const lv = this.talentLevel(id);
        if (lv >= row.maxLevel) return null;
        return row.costs[lv];
    }

    buyTalent (id: string): OpResult {
        const row = this.cfg.find<TalentRow>('talent', id);
        if (!row) return { ok: false, reason: '没有这个天赋' };
        const cost = this.talentNextCost(id);
        if (cost === null) return { ok: false, reason: '已满级' };
        if (this.data.coins < cost) return { ok: false, reason: `潮币不足（需要 ${cost}）` };
        this.data.coins -= cost;
        this.data.talents[id] = this.talentLevel(id) + 1;
        this.save();
        return { ok: true };
    }

    /** 天赋折算成本局加成。领域层只认这些数字。 */
    runMods (): RunMods {
        const m: RunMods = {};
        for (const id in this.data.talents) {
            const row = this.cfg.find<TalentRow>('talent', id);
            if (!row) continue;
            const lv = this.data.talents[id];
            const e = row.effect;
            if (e.atkAdd) m.atkAdd = (m.atkAdd || 0) + e.atkAdd * lv;
            if (e.maxHpAdd) m.maxHpAdd = (m.maxHpAdd || 0) + e.maxHpAdd * lv;
            if (e.moveSpeedPct) m.moveSpeedPct = (m.moveSpeedPct || 0) + e.moveSpeedPct * lv;
            if (e.critRateAdd) m.critRateAdd = (m.critRateAdd || 0) + e.critRateAdd * lv;
            if (e.armorAdd) m.armorAdd = (m.armorAdd || 0) + e.armorAdd * lv;
            if (e.xpPct) m.xpPct = (m.xpPct || 0) + e.xpPct * lv;
            if (e.coinPct) m.coinPct = (m.coinPct || 0) + e.coinPct * lv;
        }
        return m;
    }

    // ───────── 兑换（GDD 12.1）─────────

    /** 今日已获得（按 to 币种计） */
    exchangeGot (id: string): number {
        return this.data.daily.exchange[id] || 0;
    }

    exchangeLeft (id: string): number {
        const row = this.cfg.find<ShopRow>('shop', id);
        if (!row) return 0;
        return Math.max(0, row.dailyCap - this.exchangeGot(id));
    }

    exchange (id: string): OpResult {
        const row = this.cfg.find<ShopRow>('shop', id);
        if (!row) return { ok: false, reason: '没有这个兑换项' };
        const left = this.exchangeLeft(id);
        if (left < row.toAmount) return { ok: false, reason: `今日额度已用完（上限 ${row.dailyCap}）` };
        if (this.currency(row.from) < row.fromAmount) {
            return { ok: false, reason: `${CURRENCY_NAME[row.from]}不足（需要 ${row.fromAmount}）` };
        }
        this.addCurrency(row.from, -row.fromAmount);
        this.addCurrency(row.to, row.toAmount);
        this.data.daily.exchange[id] = this.exchangeGot(id) + row.toAmount;
        this.save();
        return { ok: true };
    }

    // ───────── 解锁 ─────────

    private unlockMet (u: UnlockCond): boolean {
        if (u.type === 'default') return true;
        if (u.type === 'clear') return this.data.cleared >= (u.layer || 1);
        if (u.type === 'achievement') {
            if (this.data.achievements.indexOf(u.achievement || '') < 0) return false;
            return !u.kills || this.data.totalKills >= u.kills;
        }
        // paid：只能靠买
        return this.data.owned.indexOf('__never__') >= 0;
    }

    /** 给玩家看的解锁条件文案 */
    unlockText (u: UnlockCond): string {
        if (u.type === 'default') return '初始可用';
        if (u.type === 'clear') return `通关第 ${u.layer} 层`;
        if (u.type === 'achievement') {
            const a = this.cfg.find<AchievementRow>('achievement', u.achievement || '');
            const base = `成就「${a ? a.name : u.achievement}」`;
            return u.kills ? `${base} + 累计击杀 ${u.kills}` : base;
        }
        return `${u.price} ${CURRENCY_NAME[u.currency || 'chaojing']}`;
    }

    /** 给卡片用的短文案（放得进 200px 宽的格子） */
    unlockShort (u: UnlockCond): string {
        if (u.type === 'default') return '';
        if (u.type === 'clear') return `通关第 ${u.layer} 层`;
        if (u.type === 'achievement') {
            const a = this.cfg.find<AchievementRow>('achievement', u.achievement || '');
            const base = a ? a.name : (u.achievement || '');
            return u.kills ? `${base} + 击杀 ${u.kills}` : base;
        }
        return `${u.price} ${CURRENCY_NAME[u.currency || 'chaojing']}`;
    }

    ownsCharacter (row: PlayerRow): boolean {
        if (row.unlock.type === 'default') return true;
        if (row.unlock.type === 'paid') return this.data.owned.indexOf(row.id) >= 0;
        return this.unlockMet(row.unlock);
    }

    /** 付费角色：扣潮晶并写入存档。 */
    buyCharacter (id: string): OpResult {
        const row = this.cfg.find<PlayerRow>('player', id);
        if (!row) return { ok: false, reason: '没有这个角色' };
        if (this.ownsCharacter(row)) return { ok: false, reason: '已经拥有' };
        const u = row.unlock;
        if (u.type !== 'paid') return { ok: false, reason: `未达成：${this.unlockText(u)}` };
        const cur = u.currency || 'chaojing';
        const price = u.price || 0;
        if (this.currency(cur) < price) return { ok: false, reason: `${CURRENCY_NAME[cur]}不足（需要 ${price}）` };
        this.addCurrency(cur, -price);
        this.data.owned.push(id);
        this.save();
        return { ok: true };
    }

    isLayerUnlocked (row: RunRow): boolean {
        return this.unlockMet(row.unlock);
    }

    /** 选中出战角色（必须已拥有），写入存档。 */
    selectChar (id: string): OpResult {
        const row = this.cfg.find<PlayerRow>('player', id);
        if (!row) return { ok: false, reason: '没有这个角色' };
        if (!this.ownsCharacter(row)) return { ok: false, reason: `未解锁：${this.unlockText(row.unlock)}` };
        this.data.selectedChar = id;
        this.save();
        return { ok: true };
    }

    /** 选中关卡（必须已解锁），写入存档。 */
    selectLayer (id: string): OpResult {
        const row = this.cfg.find<RunRow>('run', id);
        if (!row) return { ok: false, reason: '没有这个关卡' };
        if (!this.isLayerUnlocked(row)) return { ok: false, reason: `未解锁：${this.unlockText(row.unlock)}` };
        this.data.selectedLayer = id;
        this.save();
        return { ok: true };
    }

    /** 当前选中的角色 / 关卡行（存档被改坏时回落到第一行，保证界面不崩）。 */
    selectedCharRow (): PlayerRow {
        const row = this.cfg.find<PlayerRow>('player', this.data.selectedChar);
        if (row && this.ownsCharacter(row)) return row;
        return this.cfg.table<PlayerRow>('player')[0];
    }

    selectedLayerRow (): RunRow {
        const row = this.cfg.find<RunRow>('run', this.data.selectedLayer);
        if (row && this.isLayerUnlocked(row)) return row;
        return this.cfg.table<RunRow>('run')[0];
    }

    /** 当前已拥有的角色 id 列表（界面与结算对比用） */
    ownedCharacters (): string[] {
        const out: string[] = [];
        const rows = this.cfg.table<PlayerRow>('player');
        for (let i = 0; i < rows.length; i++) {
            if (this.ownsCharacter(rows[i])) out.push(rows[i].id);
        }
        return out;
    }

    // ───────── 设置（第四包）─────────

    /** 更新设置（逐字段钳制 + 落盘），返回更新后的完整设置。应用到音频/震屏/缩放由表现层做。 */
    updateSettings (patch: Partial<Settings>): Settings {
        const cur = this.data.settings || defaultSettings();
        const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
        if (typeof patch.sfxOn === 'boolean') cur.sfxOn = patch.sfxOn;
        if (typeof patch.sfxVolume === 'number' && isFinite(patch.sfxVolume)) cur.sfxVolume = clamp(patch.sfxVolume, 0, 1);
        if (typeof patch.bgmOn === 'boolean') cur.bgmOn = patch.bgmOn;
        if (typeof patch.bgmVolume === 'number' && isFinite(patch.bgmVolume)) cur.bgmVolume = clamp(patch.bgmVolume, 0, 1);
        if (typeof patch.shakeLevel === 'number' && isFinite(patch.shakeLevel)) cur.shakeLevel = Math.round(clamp(patch.shakeLevel, 0, 2));
        if (typeof patch.cameraZoom === 'number' && isFinite(patch.cameraZoom)) cur.cameraZoom = clamp(patch.cameraZoom, 1.0, 1.8);
        this.data.settings = cur;
        this.save();
        return cur;
    }

    /**
     * 重置存档：回到新存档初始值，但保留玩家设置（音量/缩放等偏好不该被清档带走）。
     * 调用方（设置页）负责二次确认，这里不做确认。
     */
    /** 无尽模式是否解锁：通关第 5 层。 */
    endlessUnlocked (): boolean { return this.data.cleared >= 5; }

    /** 记录无尽纪录，返回是否刷新最佳。 */
    recordEndless (rec: { wave: number; timeSec: number; kills: number }): boolean {
        const best = this.data.endlessBest;
        const isBest = rec.wave > best.wave || (rec.wave === best.wave && rec.timeSec > best.timeSec);
        if (isBest) {
            this.data.endlessBest = { wave: rec.wave, timeSec: Math.floor(rec.timeSec), kills: rec.kills };
            this.save();
        }
        return isBest;
    }

    resetSave (): void {
        const settings = this.data.settings;
        const fresh = defaultSave();
        fresh.settings = settings;
        Object.assign(this.data, fresh);
        this.save();
    }

    // ───────── 羽匣抽奖（第四包）─────────

    /** 羽匣奖池：skill 表 pool='gacha' 的全部技能行（当前 16 个）。 */
    gachaPool (): SkillRow[] {
        const rows = this.cfg.table<SkillRow>('skill');
        const out: SkillRow[] = [];
        for (let i = 0; i < rows.length; i++) {
            if (rows[i].pool === 'gacha') out.push(rows[i]);
        }
        return out;
    }

    /**
     * 羽匣已解锁技能 id 列表（副本）。
     * 只含 pool='gacha' 且已抽到的；initial 技能不在内。
     * domain 技能池过滤口径：可用技能 = pool='initial' ∪ unlockedSkills()。
     */
    unlockedSkills (): string[] {
        return this.data.unlockedSkills.slice();
    }

    /** 某个技能当前是否可用（initial 恒可用，gacha 需已抽到）。 */
    isSkillUnlocked (id: string): boolean {
        const row = this.cfg.find<SkillRow>('skill', id);
        if (!row) return false;
        if (row.pool === 'initial') return true;
        return this.data.unlockedSkills.indexOf(id) >= 0;
    }

    /** 当前全部可用技能 id（initial + 羽匣已解锁），domain 过滤可直接用这个。 */
    availableSkillIds (): string[] {
        const rows = this.cfg.table<SkillRow>('skill');
        const out: string[] = [];
        for (let i = 0; i < rows.length; i++) {
            if (rows[i].pool === 'initial' || this.data.unlockedSkills.indexOf(rows[i].id) >= 0) out.push(rows[i].id);
        }
        return out;
    }

    /** 抽 count 次的实际花费（优先扣抽奖券，不足折汐羽）；界面展示与扣费共用，保证一致。 */
    gachaCost (count: number): { tickets: number; xiyu: number; affordable: boolean } {
        const units = count >= 10 ? GACHA.tenCostUnits : Math.max(1, Math.floor(count)) * GACHA.ticketPerDraw;
        const tickets = Math.min(this.data.tickets, units);
        const xiyu = (units - tickets) * GACHA.xiyuPerDraw;
        return { tickets, xiyu, affordable: this.data.xiyu >= xiyu };
    }

    /**
     * 抽奖：count=1 单抽，count=10 十连。
     * 每抽：保底计数达到 GACHA.pity-1 时必出新技能；否则 unlockChance 概率出新技能，
     * 没出给技能残页补偿；奖池全部解锁后每抽直接给 fullCompPages 补偿。
     * 新技能在未解锁集合内按稀有度加权随机，已解锁不重复。
     * rng 可注入（单测复现）；缺省 Math.random——抽奖是平台层随机，不进 domain 的 seeded RNG。
     */
    drawGacha (count: number, rng?: () => number): GachaResult {
        const rand = rng || Math.random;
        const n = count >= 10 ? 10 : Math.max(1, Math.floor(count));
        const cost = this.gachaCost(n);
        if (!cost.affordable) {
            return {
                ok: false,
                reason: `汐羽不足（需要 ${cost.xiyu}，抽奖券与汐羽均由游戏内产出）`,
                items: [], costTickets: 0, costXiyu: 0,
            };
        }
        this.data.tickets -= cost.tickets;
        this.data.xiyu -= cost.xiyu;

        const pool = this.gachaPool();
        const items: GachaItem[] = [];
        for (let i = 0; i < n; i++) {
            this.data.gachaTotal++;
            const locked: SkillRow[] = [];
            for (let k = 0; k < pool.length; k++) {
                if (this.data.unlockedSkills.indexOf(pool[k].id) < 0) locked.push(pool[k]);
            }
            if (!locked.length) {
                this.data.pages += GACHA.fullCompPages;
                this.data.gachaPity = 0;
                items.push({ skillId: null, pity: false, compPages: GACHA.fullCompPages });
                continue;
            }
            const pityHit = this.data.gachaPity >= GACHA.pity - 1;
            if (pityHit || rand() < GACHA.unlockChance) {
                const row = this.pickGachaSkill(locked, rand);
                this.data.unlockedSkills.push(row.id);
                this.data.gachaPity = 0;
                items.push({ skillId: row.id, pity: pityHit, compPages: 0 });
            } else {
                this.data.gachaPity++;
                this.data.pages += GACHA.compPages;
                items.push({ skillId: null, pity: false, compPages: GACHA.compPages });
            }
        }
        this.save();
        return { ok: true, items, costTickets: cost.tickets, costXiyu: cost.xiyu };
    }

    /** 未解锁集合内按稀有度加权抽一个。 */
    private pickGachaSkill (locked: SkillRow[], rand: () => number): SkillRow {
        let total = 0;
        for (let i = 0; i < locked.length; i++) total += GACHA.rarityWeight[locked[i].rarity] || 10;
        let roll = rand() * total;
        for (let i = 0; i < locked.length; i++) {
            roll -= GACHA.rarityWeight[locked[i].rarity] || 10;
            if (roll < 0) return locked[i];
        }
        return locked[locked.length - 1];
    }

    // ───────── 结算 ─────────

    /**
     * 一局结束入账。奖励口径来自 run.reward：击杀潮币 + 通关潮币 / 汐羽，
     * 潮币再乘天赋「拾贝」。首次通关会顺带判定成就（成就奖励潮晶）。
     */
    /**
     * 最小埋点：局末把 World.analytics() 快照追加落盘（本地 KV，不接上报通道）。
     * 只保留最近 ANALYTICS_CAP 局；存储损坏时从空开始，不影响结算。
     */
    recordAnalytics (record: { [k: string]: any }): void {
        const list = this.loadAnalytics();
        list.push(record);
        while (list.length > ANALYTICS_CAP) list.shift();
        try {
            this.store.setItem(ANALYTICS_KEY, JSON.stringify(list));
        } catch (err) {
            // 存储写满 / 隐私模式：丢弃本次埋点，不影响当局
        }
    }

    loadAnalytics (): { [k: string]: any }[] {
        try {
            const raw = this.store.getItem(ANALYTICS_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (err) {
            return [];
        }
    }

    settle (run: RunRow, input: SettleInput): SettleResult {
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
        this.data.daily.tasks.runs++;
        this.data.daily.tasks.kills += input.kills;
        if (input.cleared) this.data.daily.tasks.clears++;

        const firstClear = input.cleared && run.index > this.data.cleared;
        if (firstClear) this.data.cleared = run.index;

        const achievements: string[] = [];
        let crystal = 0;
        const list = this.cfg.table<AchievementRow>('achievement');
        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            if (this.data.achievements.indexOf(a.id) >= 0) continue;
            const met = (a.cond.type === 'clear' && input.cleared && run.index >= a.cond.layer)
                || (a.cond.type === 'kills' && this.data.totalKills >= a.cond.count)
                || (a.cond.type === 'runs' && this.data.runs >= a.cond.count);
            // endlessWaves：无尽模式结算走 recordEndless，暂不在此判定
            if (met) {
                this.data.achievements.push(a.id);
                crystal += a.rewardCrystal;
                achievements.push(a.id);
            }
        }
        this.data.crystal += crystal;

        const after = this.ownedCharacters();
        const characters: string[] = [];
        for (let i = 0; i < after.length; i++) {
            if (before.indexOf(after[i]) < 0) characters.push(after[i]);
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
