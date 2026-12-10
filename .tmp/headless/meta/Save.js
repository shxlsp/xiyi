"use strict";
// 存档（局外成长）。零 cc 依赖：存储通过 KV 接口注入，浏览器给 localStorage，无头测试给内存实现。
//
// 口径：存档只存「玩家自己挣来的东西」（货币 / 天赋等级 / 已拥有角色 / 成就 / 每日兑换计数）。
// 关卡是否解锁、角色是否可用都由存档 + 配置表推导，不单独存布尔位，避免存档和表不一致。
Object.defineProperty(exports, "__esModule", { value: true });
exports.SAVE_VERSION = exports.SAVE_KEY = void 0;
exports.defaultSave = defaultSave;
exports.loadSave = loadSave;
exports.writeSave = writeSave;
exports.memoryStore = memoryStore;
exports.SAVE_KEY = 'xiyi_save_v1';
exports.SAVE_VERSION = 1;
/**
 * 新存档的初始值。
 * ⚠️ 潮币 500 / 潮晶 200 / 汐羽 5 是**本地测试初始值**：内购与新手礼包接入前，
 * 让商城和付费角色（聆汐 198 潮晶）能在本地走通。正式上线前必须换成真实发放口径。
 */
function defaultSave() {
    return {
        version: exports.SAVE_VERSION,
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
function loadSave(store) {
    const base = defaultSave();
    let raw = null;
    try {
        raw = store.getItem(exports.SAVE_KEY);
    }
    catch (err) {
        return base;
    }
    if (!raw)
        return base;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch (err) {
        return base;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== exports.SAVE_VERSION)
        return base;
    // 逐字段合并：老存档缺字段时用默认值补，类型不对的字段丢弃
    const num = (v, d) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : d);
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
            if (typeof v === 'number' && isFinite(v) && v > 0)
                out.talents[k] = Math.floor(v);
        }
    }
    if (Array.isArray(parsed.owned)) {
        for (let i = 0; i < parsed.owned.length; i++) {
            if (typeof parsed.owned[i] === 'string' && out.owned.indexOf(parsed.owned[i]) < 0)
                out.owned.push(parsed.owned[i]);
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
                if (typeof v === 'number' && isFinite(v) && v > 0)
                    out.daily.exchange[k] = v;
            }
        }
    }
    return out;
}
function writeSave(store, data) {
    try {
        store.setItem(exports.SAVE_KEY, JSON.stringify(data));
    }
    catch (err) {
        // 存储写满 / 隐私模式：不影响当局，只丢这次落盘
    }
}
/** 内存实现（无头测试 / 隐私模式兜底） */
function memoryStore() {
    const map = {};
    return {
        getItem: (k) => (k in map ? map[k] : null),
        setItem: (k, v) => { map[k] = v; },
    };
}
