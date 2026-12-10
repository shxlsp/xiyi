// 存档（局外成长）。零 cc 依赖：存储通过 KV 接口注入，浏览器给 localStorage，无头测试给内存实现。
//
// 口径：存档只存「玩家自己挣来的东西」（货币 / 天赋等级 / 已拥有角色 / 成就 / 每日兑换计数）。
// 关卡是否解锁、角色是否可用都由存档 + 配置表推导，不单独存布尔位，避免存档和表不一致。

/** 键值存储接口（localStorage 的最小子集） */
export interface KV {
    getItem (key: string): string | null;
    setItem (key: string, value: string): void;
}

export const SAVE_KEY = 'xiyi_save_v1';
export const SAVE_VERSION = 1;

export interface DailyState {
    /** 本地日期 'YYYY-MM-DD'，跨天重置兑换额度 */
    date: string;
    /** 兑换项 id → 今日已获得数量（按 to 币种计） */
    exchange: { [id: string]: number };
}

export interface SaveData {
    version: number;
    /** 潮币 */
    coins: number;
    /** 汐羽 */
    xiyu: number;
    /** 潮砂 */
    sand: number;
    /** 技能残页 */
    pages: number;
    /** 潮晶（付费货币，本地阶段只来自成就奖励与初始值） */
    crystal: number;
    /** 抽奖券 */
    tickets: number;
    /** 天赋 id → 等级 */
    talents: { [id: string]: number };
    /** 已通关的最高层序号（0 = 还没通关过任何一层） */
    cleared: number;
    /** 额外拥有的角色 id（初始可用的角色不写进来） */
    owned: string[];
    achievements: string[];
    totalKills: number;
    runs: number;
    /** 当前选中的出战角色 / 关卡（界面选择，跨启动保留） */
    selectedChar: string;
    selectedLayer: string;
    daily: DailyState;
}

/**
 * 新存档的初始值。
 * ⚠️ 潮币 500 / 潮晶 200 / 汐羽 5 是**本地测试初始值**：内购与新手礼包接入前，
 * 让商城和付费角色（聆汐 198 潮晶）能在本地走通。正式上线前必须换成真实发放口径。
 */
export function defaultSave (): SaveData {
    return {
        version: SAVE_VERSION,
        coins: 500,
        xiyu: 5,
        sand: 0,
        pages: 0,
        crystal: 200,
        tickets: 0,
        talents: {},
        cleared: 0,
        owned: [],
        achievements: [],
        totalKills: 0,
        runs: 0,
        selectedChar: 'axi',
        selectedLayer: 'layer1',
        daily: { date: '', exchange: {} },
    };
}

/** 读档。损坏 / 版本不符 / 字段缺失都退回新存档（不抛错，避免卡启动）。 */
export function loadSave (store: KV): SaveData {
    const base = defaultSave();
    let raw: string | null = null;
    try {
        raw = store.getItem(SAVE_KEY);
    } catch (err) {
        return base;
    }
    if (!raw) return base;
    let parsed: any;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        return base;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== SAVE_VERSION) return base;

    // 逐字段合并：老存档缺字段时用默认值补，类型不对的字段丢弃
    const num = (v: any, d: number): number => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : d);
    const out = base;
    out.coins = num(parsed.coins, base.coins);
    out.xiyu = num(parsed.xiyu, base.xiyu);
    out.sand = num(parsed.sand, base.sand);
    out.pages = num(parsed.pages, base.pages);
    out.crystal = num(parsed.crystal, base.crystal);
    out.tickets = num(parsed.tickets, base.tickets);
    out.cleared = num(parsed.cleared, 0);
    out.selectedChar = typeof parsed.selectedChar === 'string' ? parsed.selectedChar : base.selectedChar;
    out.selectedLayer = typeof parsed.selectedLayer === 'string' ? parsed.selectedLayer : base.selectedLayer;
    out.totalKills = num(parsed.totalKills, 0);
    out.runs = num(parsed.runs, 0);
    if (parsed.talents && typeof parsed.talents === 'object') {
        for (const k in parsed.talents) {
            const v = parsed.talents[k];
            if (typeof v === 'number' && isFinite(v) && v > 0) out.talents[k] = Math.floor(v);
        }
    }
    if (Array.isArray(parsed.owned)) {
        for (let i = 0; i < parsed.owned.length; i++) {
            if (typeof parsed.owned[i] === 'string' && out.owned.indexOf(parsed.owned[i]) < 0) out.owned.push(parsed.owned[i]);
        }
    }
    if (Array.isArray(parsed.achievements)) {
        for (let i = 0; i < parsed.achievements.length; i++) {
            if (typeof parsed.achievements[i] === 'string' && out.achievements.indexOf(parsed.achievements[i]) < 0) {
                out.achievements.push(parsed.achievements[i]);
            }
        }
    }
    if (parsed.daily && typeof parsed.daily === 'object') {
        out.daily.date = typeof parsed.daily.date === 'string' ? parsed.daily.date : '';
        if (parsed.daily.exchange && typeof parsed.daily.exchange === 'object') {
            for (const k in parsed.daily.exchange) {
                const v = parsed.daily.exchange[k];
                if (typeof v === 'number' && isFinite(v) && v > 0) out.daily.exchange[k] = v;
            }
        }
    }
    return out;
}

export function writeSave (store: KV, data: SaveData): void {
    try {
        store.setItem(SAVE_KEY, JSON.stringify(data));
    } catch (err) {
        // 存储写满 / 隐私模式：不影响当局，只丢这次落盘
    }
}

/** 内存实现（无头测试 / 隐私模式兜底） */
export function memoryStore (): KV {
    const map: { [k: string]: string } = {};
    return {
        getItem: (k: string): string | null => (k in map ? map[k] : null),
        setItem: (k: string, v: string): void => { map[k] = v; },
    };
}
