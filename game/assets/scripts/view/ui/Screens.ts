// 局外界面（第四包）：底部 5 tab「角色 / 商城 / 主页 / 抽奖 / 设置」+ 关卡子页 + 结算。
//
// tab 容器缓存各面板节点：切 tab 只切换显隐、不重建，面板状态（滚动位置/抽奖结果等）保持；
// 带 arg 的 show（选角色焦点、商城子页、抽奖结果、结算返回）才重建目标面板，保证数据新鲜；
// 货币/出战等跨面板数据变化时，变更方 dropPanel 失效相关缓存面板，下次切过去时重建。
// 所有可点区域都登记成热点（UiKit.tap），无头自测按热点坐标真实点击；隐藏面板热点不报。
import { Label, Node, tween, Vec3 } from 'cc';
import { audio } from '../../core/AudioService';
import { ConfigManager } from '../../data/ConfigManager';
import { AchievementRow, CurrencyId, DailyRow, EnemyRow, PlayerRow, RunRow, ShopRow, SkillRow, TalentRow } from '../../data/tables';
import { CURRENCY_NAME, GACHA, GachaResult, Meta, SettleResult } from '../../meta/Meta';
import { SAVE_VERSION } from '../../meta/Save';
import { Screen } from '../Screen';
import type { SkillCard } from '../../domain/battle/Skills';
import { UI_COLORS, UI_SKINS, UiKit } from './UiKit';

/** 稀有度 → 卡牌底框资源键（uic_card_fine 是抽奖「精良」档，局内用不到） */
const CARD_SKIN: { [rarity: string]: string } = {
    common: 'uic:uic_card_common',
    rare: 'uic:uic_card_rare',
    epic: 'uic:uic_card_epic',
    legend: 'uic:uic_card_legend',
};
const CARD_SKIN_AWAKE = 'uic:uic_card_awake';

/** menu 是旧名（结算/放弃本局等老调用点），等价 home。layer 是主页下的选层子页，高亮主页 tab。 */
export type ScreenName = 'menu' | 'home' | 'char' | 'layer' | 'shop' | 'gacha' | 'settings' | 'achieve';
export type TabName = 'char' | 'shop' | 'home' | 'gacha' | 'settings';

/** 游戏版本号（设置页「关于」展示；发版时改这里） */
export const GAME_VERSION = '0.6.2';

/** 底部 tab 栏高度与安全区留白（竖屏底部手势区，内容区不要侵入 barTop 以下） */
export const TAB_BAR_H = 118;
export const TAB_SAFE_BOTTOM = 28;

const TABS: { name: TabName; label: string; glyph: string }[] = [
    { name: 'char', label: '角色', glyph: '角' },
    { name: 'shop', label: '商城', glyph: '商' },
    { name: 'home', label: '主页', glyph: '主' },
    { name: 'gacha', label: '抽奖', glyph: '羽' },
    { name: 'settings', label: '设置', glyph: '设' },
];

interface ShellState {
    panels: { [name: string]: Node };
    tabBar: Node | null;
    current: string;
}

export interface ScreenHost {
    cfg: ConfigManager;
    meta: Meta;
    /** 切到另一个界面 */
    show (name: ScreenName, arg?: any): void;
    /** 开一局 */
    startBattle (charId: string, layerId: string, seed?: number, endless?: boolean): void;
    /** 暂停面板：继续 / 放弃本局（放弃按失败结算，只拿击杀奖励） */
    resume (): void;
    quitBattle (): void;
    /** 顶部提示 */
    toast (msg: string): void;
}

export interface LevelUpInfo {
    level: number;
    cards: SkillCard[];
    /** 剩余免费刷新次数 */
    refreshesLeft: number;
    /** 跳过能拿多少局内潮币 */
    skipCoins: number;
    onChoose (i: number): void;
    onRefresh (): void;
    onSkip (): void;
}

export interface ResultInfo {
    run: RunRow;
    charId: string;
    outcome: 'defeat' | 'timeout';
    kills: number;
    level: number;
    time: number;
    settle: SettleResult;
    /** 下一层 id（没有 / 未解锁为 null） */
    nextLayerId: string | null;
    /** 无尽模式结算（第四包，非无尽为 null） */
    endless?: { wave: number; timeSec: number; kills: number; isBest: boolean; best: { wave: number; timeSec: number; kills: number } } | null;
}

/** 界面用到的全部资源键（启动时一次性加载） */
export function uiSkinList (): string[] {
    const out: string[] = [
        'bg:qiyu',
        UI_SKINS.btnMain, UI_SKINS.btnSub, UI_SKINS.btnSmall, UI_SKINS.lock,
        UI_SKINS.tabOn, UI_SKINS.tabOff,
        CARD_SKIN.common, CARD_SKIN.rare, CARD_SKIN.epic, CARD_SKIN.legend, CARD_SKIN_AWAKE,
    ];
    for (const k in UI_SKINS.currency) out.push((UI_SKINS.currency as any)[k]);
    return out;
}

export class Screens {
    /** 建 tab 容器（shell）并显示目标面板。Game 持有 shell 跨战斗复用，面板缓存不丢。 */
    static build (parent: Node, host: ScreenHost, name: ScreenName, arg: any): Node {
        const vis = Screen.visible();
        const shell = UiKit.root(parent, 'screen-shell', vis.w, vis.h);
        (shell as any).__xiyiShell = { panels: {}, tabBar: null, current: '' } as ShellState;
        Screens.showPanel(shell, host, name, arg);
        return shell;
    }

    /**
     * 在已有 shell 里切面板：无 arg 且面板已缓存 → 只显隐切换（状态保持）；
     * 带 arg → 重建目标面板（arg 是新状态，如角色焦点/抽奖结果）；
     * arg.refreshAll → 失效全部缓存（结算返回/重置存档后）。
     */
    static showPanel (shell: Node, host: ScreenHost, name: ScreenName, arg?: any): void {
        const st = (shell as any).__xiyiShell as ShellState;
        const vis = Screen.visible();
        const target: string = name === 'menu' ? 'home' : name;
        if (arg && arg.refreshAll) {
            for (const k in st.panels) Screens.destroyPanel(st, k);
        }
        let panel = st.panels[target];
        if (panel && arg) {
            Screens.destroyPanel(st, target);
            panel = undefined as any;
        }
        if (!panel) {
            panel = UiKit.root(shell, `screen-${target}`, vis.w, vis.h);
            if (target === 'home') Screens.home(panel, host, vis);
            else if (target === 'char') Screens.character(panel, host, vis, arg);
            else if (target === 'layer') Screens.layer(panel, host, vis);
            else if (target === 'shop') Screens.shop(panel, host, vis, arg);
            else if (target === 'gacha') Screens.gacha(panel, host, vis, arg);
            else if (target === 'achieve') Screens.achieve(panel, host, vis);
            else Screens.settings(panel, host, vis);
            st.panels[target] = panel;
        }
        for (const k in st.panels) st.panels[k].active = k === target;
        st.current = target;
        Screens.buildTabBar(shell, host, vis, (target === 'layer' || target === 'achieve') ? 'home' : (target as TabName));
        UiKit.pruneTaps();
    }

    /** 失效一个缓存面板（跨面板数据变了时调用，如买了天赋后主页货币要刷新）。panelRoot 为当前面板。 */
    static dropPanel (panelRoot: Node, name: ScreenName): void {
        const shell = panelRoot.parent;
        if (!shell) return;
        const st = (shell as any).__xiyiShell as ShellState | undefined;
        if (!st) return;
        const target = name === 'menu' ? 'home' : name;
        if (target !== st.current) Screens.destroyPanel(st, target);
    }

    private static destroyPanel (st: ShellState, name: string): void {
        const panel = st.panels[name];
        if (!panel) return;
        UiKit.removeTapsUnder(panel);
        panel.destroy();
        delete st.panels[name];
    }

    /** 底部 5 tab 栏：主页居中大按钮凸起，当前 tab 高亮，底部留安全区。每次切面板重建（保证高亮正确）。 */
    private static buildTabBar (shell: Node, host: ScreenHost, vis: { w: number; h: number }, current: TabName): void {
        const st = (shell as any).__xiyiShell as ShellState;
        if (st.tabBar) {
            UiKit.removeTapsUnder(st.tabBar);
            st.tabBar.destroy();
            st.tabBar = null;
        }
        const bottom = -vis.h / 2;
        const bar = UiKit.box(shell, vis.w, TAB_BAR_H + TAB_SAFE_BOTTOM, 0,
            bottom + (TAB_BAR_H + TAB_SAFE_BOTTOM) / 2, UI_COLORS.bg, 242, 0);
        st.tabBar = bar;
        // 顶部分隔线
        UiKit.box(bar, vis.w, 2, 0, (TAB_BAR_H + TAB_SAFE_BOTTOM) / 2 - 1, UI_COLORS.line, 255, 0);

        const cellW = vis.w / TABS.length;
        for (let i = 0; i < TABS.length; i++) {
            const tab = TABS[i];
            const x = -vis.w / 2 + cellW * (i + 0.5);
            const isHome = tab.name === 'home';
            const active = tab.name === current;
            if (isHome) {
                // 主页：凸起大圆钮 + 外圈描边（弹壳式中心主入口），选中时整钮青绿
                const cy = TAB_BAR_H / 2 - 2;
                UiKit.box(bar, 124, 124, x, cy, UI_COLORS.bg, 255, 62, UI_COLORS.line);
                const btn = UiKit.box(bar, 112, 112, x, cy,
                    active ? 0x1f8a70 : UI_COLORS.panelLight, 255, 56,
                    active ? UI_COLORS.accent : UI_COLORS.line);
                const icon = UiKit.iconFit(btn, (UI_SKINS.tabIcon as any)[tab.name], 0, 12, 54, 54);
                if (!icon) {
                    UiKit.bold(UiKit.text(btn, tab.glyph, 0, 12, 40, active ? 0xffffff : UI_COLORS.accent));
                }
                UiKit.bold(UiKit.text(btn, tab.label, 0, -34, 21, active ? 0xffffff : UI_COLORS.sub));
                UiKit.tap(btn, `tab-${tab.name}`, () => host.show(tab.name));
                continue;
            }
            // 其余 tab：选中态 = 高亮药丸底 + 图标上浮放大 + 标签加粗变色 + 底部指示点
            const lift = active ? 8 : 0;
            const cell = UiKit.root(bar, `tabcell-${tab.name}`, cellW, TAB_BAR_H);
            cell.setPosition(x, 10, 0);
            if (active) UiKit.box(cell, cellW - 18, 96, 0, 2, 0x17394a, 255, 20, UI_COLORS.accent);
            const icon = UiKit.iconFit(cell, (UI_SKINS.tabIcon as any)[tab.name], 0, 16 + lift, active ? 50 : 42, active ? 50 : 42);
            if (!icon) {
                // 图标资产未补：单字徽记占位（补图后 iconFit 自动命中，不用改代码）
                UiKit.box(cell, active ? 52 : 46, active ? 52 : 46, 0, 16 + lift,
                    active ? UI_COLORS.accent : 0x22394a, 255, 14, active ? 0xffffff : UI_COLORS.line);
                UiKit.bold(UiKit.text(cell, tab.glyph, 0, 16 + lift, active ? 30 : 26,
                    active ? 0x0b1a24 : UI_COLORS.sub));
            }
            const label = UiKit.text(cell, tab.label, 0, -30 + lift, 19,
                active ? UI_COLORS.accent : UI_COLORS.sub);
            if (active) {
                UiKit.bold(label);
                UiKit.box(cell, 8, 8, 0, -52, UI_COLORS.accent, 255, 4, -1);
            }
            UiKit.tap(cell, `tab-${tab.name}`, () => host.show(tab.name));
        }
    }

    // ───────── 公共部件 ─────────

    private static backdrop (root: Node, vis: { w: number; h: number }, dim: number): void {
        // 背景铺满（长屏会裁掉两侧一点，而不是上下留黑边）
        UiKit.iconCover(root, 'bg:qiyu', 0, 0, vis.w, vis.h);
        UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, dim, 0);
    }

    /** 页头。tab 页不带返回（底部 tab 切换）；子页（选层）传 backTo 显示返回。 */
    private static header (root: Node, host: ScreenHost, vis: { w: number; h: number }, title: string, backTo?: ScreenName): void {
        const top = vis.h / 2;
        UiKit.bold(UiKit.text(root, title, 0, top - 62, 32, UI_COLORS.text));
        if (backTo) {
            UiKit.button(root, 'back', '返回', -vis.w / 2 + 84, top - 62, {
                skin: UI_SKINS.btnSmall, w: 120, h: 56, size: 22, onTap: () => host.show(backTo as ScreenName),
            });
        }
    }

    private static currencies (root: Node, meta: Meta, y: number, ids: CurrencyId[]): void {
        const items: { skin: string; value: string }[] = [];
        for (let i = 0; i < ids.length; i++) {
            items.push({ skin: (UI_SKINS.currency as any)[ids[i]], value: String(meta.currency(ids[i])) });
        }
        UiKit.currencyBar(root, 0, y, items);
    }

    private static weaponText (p: PlayerRow): string {
        const w = p.weapon;
        const kind = w.kind === 'melee'
            ? `近战 ${w.meleeArcDeg}°`
            : (w.homing > 0 ? '追踪' : (w.splashRadius > 0 ? '溅射' : '直射'));
        const parts = [kind, `伤害 ${Math.round(w.damageMult * 100)}%`, `冷却 ${w.cooldown}s`, `射程 ${w.range}`];
        if (w.count > 1) parts.push(`${w.count} 发`);
        if (w.knockback > 0) parts.push(`击退 ${w.knockback}`);
        if (w.splashRadius > 0) parts.push(`溅射 ${w.splashRadius}px`);
        return parts.join(' · ');
    }

    // ───────── 主页（原主菜单 + 选层入口，角色/商城走底部 tab）─────────

    private static home (root: Node, host: ScreenHost, vis: { w: number; h: number }): void {
        // 第五包重做（参考弹壳特攻队主页）：立绘作视觉中心、开始按钮贴底部栏上方、
        // 顶部货币栏、关卡进度条、双卡片功能入口。布局全部锚定 top/bottom，长屏只拉开中段。
        const top = vis.h / 2;
        const bottom = -vis.h / 2;
        const meta = host.meta;
        const char = meta.selectedCharRow();
        const run = meta.selectedLayerRow();
        Screens.backdrop(root, vis, 80);

        // 顶部：货币栏 + 标题
        Screens.currencies(root, meta, top - 54, ['chaobi', 'xiyu', 'chaojing', 'choujiangquan']);
        UiKit.bold(UiKit.text(root, '汐 翼', 0, top - 148, 64, 0xffffff));
        UiKit.text(root, '秘 境 远 征 · 肉 鸽', 0, top - 200, 20, UI_COLORS.accent);

        // 中段：当前角色立绘（光晕底 + 立绘 + 名牌）
        const illY = top - 520;
        UiKit.box(root, 470, 560, 0, illY, 0x12303f, 120, 235, -1);
        UiKit.iconFit(root, char.ill, 0, illY, 400, 580);
        const plate = UiKit.box(root, 440, 74, 0, illY - 300, UI_COLORS.panel, 238, 16, UI_COLORS.line);
        UiKit.bold(UiKit.text(plate, `${char.name} · ${char.title}`, 0, 16, 26, 0xffffff));
        UiKit.text(plate, `【${char.traitName}】${char.role}`, 0, -18, 17, UI_COLORS.accent);
        UiKit.tap(plate, 'home-char', () => host.show('char'));

        // 关卡进度卡（点卡选层）：已通关进度 + 当前层
        const layerCardY = bottom + TAB_BAR_H + TAB_SAFE_BOTTOM + 340;
        const layerCard = UiKit.box(root, 660, 104, 0, layerCardY, UI_COLORS.panel, 242, 18, UI_COLORS.line);
        UiKit.bold(UiKit.textLeft(layerCard, `第 ${run.index} 层 · ${run.name}`, -300, 24, 420, 26, 0xffffff));
        UiKit.textRight(layerCard, '选层 ›', 300, 24, 120, 20, UI_COLORS.accent);
        UiKit.textLeft(layerCard, `撑 ${run.duration}s 通关 · 已通关 ${meta.data.cleared}/5 层`, -300, -12, 420, 17, UI_COLORS.sub);
        UiKit.progressBar(layerCard, 0, -38, 600, meta.data.cleared / 5);
        UiKit.tap(layerCard, 'home-layer', () => host.show('layer'));

        // 双入口卡：天赋（商城）/ 羽匣（抽奖），带当前状态小字
        const entryY = bottom + TAB_BAR_H + TAB_SAFE_BOTTOM + 226;
        const entries: { id: string; title: string; sub: string; go: ScreenName }[] = [
            { id: 'home-shop', title: '天赋强化', sub: `潮币 ${meta.data.coins} · 永久成长`, go: 'shop' },
            {
                id: 'home-gacha', title: '羽匣',
                sub: `技能 ${meta.unlockedSkills().length}/${meta.gachaPool().length} · 券 ${meta.data.tickets}`,
                go: 'gacha',
            },
        ];
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            const x = i === 0 ? -168 : 168;
            const card = UiKit.box(root, 320, 84, x, entryY, UI_COLORS.panel, 242, 16, UI_COLORS.line);
            UiKit.bold(UiKit.text(card, e.title, 0, 16, 24, UI_COLORS.gold));
            UiKit.text(card, e.sub, 0, -18, 16, UI_COLORS.sub);
            UiKit.tap(card, e.id, () => host.show(e.go));
        }

        // 开始游戏：底部栏上方醒目大按钮，直接开局（选层走上方关卡卡）
        UiKit.actionButton(root, 'go-layer', '开始游戏', 0, bottom + TAB_BAR_H + TAB_SAFE_BOTTOM + 118, {
            w: 540, h: 112, state: 'primary', size: 38,
            sub: `${char.name} 出战 · 第 ${run.index} 层 ${run.name}`,
            onTap: () => host.startBattle(char.id, run.id),
        });
        const statsY = bottom + TAB_BAR_H + TAB_SAFE_BOTTOM + 34;
        const dailyRows = host.cfg.table<DailyRow>('daily');
        let claimable = 0;
        for (let i = 0; i < dailyRows.length; i++) {
            if (!meta.dailyClaimed(dailyRows[i].id) && meta.dailyProgress(dailyRows[i]) >= dailyRows[i].target) claimable++;
        }
        const stats = UiKit.box(root, 560, 44, 0, statsY, UI_COLORS.panel, 200, 12,
            claimable > 0 ? UI_COLORS.gold : UI_COLORS.line);
        UiKit.text(stats, claimable > 0
            ? `每日任务有 ${claimable} 个奖励可领 ›`
            : `成就 ${meta.data.achievements.length}/${host.cfg.table<AchievementRow>('achievement').length} · 每日任务 ›`,
            0, 0, 17, claimable > 0 ? UI_COLORS.gold : UI_COLORS.sub);
        UiKit.tap(stats, 'home-achieve', () => host.show('achieve'));
        if (meta.data.runs === 0) {
            // 新手引导（第六包）：首局前主页气泡，点开始游戏即进入教学局内提示
            const bubble = UiKit.box(root, 620, 76, 0, top - 252, 0x17394a, 245, 16, UI_COLORS.accent);
            UiKit.bold(UiKit.text(bubble, '第一次远征：拖动屏幕移动，武器会自动攻击', 0, 16, 20, 0xffffff));
            UiKit.text(bubble, '涨潮时站进光圈、避开红色预警，撑满时长即通关', 0, -18, 17, UI_COLORS.accent);
        }
    }

    // ───────── 角色 ─────────

    private static character (root: Node, host: ScreenHost, vis: { w: number; h: number }, arg: any): void {
        const top = vis.h / 2;
        const meta = host.meta;
        Screens.backdrop(root, vis, 190);
        Screens.header(root, host, vis, '选择角色');

        const rows = host.cfg.table<PlayerRow>('player');
        const current = host.cfg.find<PlayerRow>('player', arg && arg.focus) || meta.selectedCharRow();
        const cardW = 340;
        const cardH = 126;
        const gap = 14;
        const gridTop = top - 120;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const col = i % 2;
            const r = Math.floor(i / 2);
            const x = (col === 0 ? -1 : 1) * (cardW / 2 + gap / 2);
            const y = gridTop - cardH / 2 - r * (cardH + gap);
            const owned = meta.ownsCharacter(row);
            const selected = row.id === current.id;
            const card = UiKit.box(root, cardW, cardH, x, y, selected ? UI_COLORS.panelLight : UI_COLORS.panel, 255, 14,
                selected ? UI_COLORS.accent : UI_COLORS.line);
            UiKit.iconFit(card, row.avatar, -cardW / 2 + 62, 0, 96, 96);
            UiKit.bold(UiKit.textLeft(card, row.name, -cardW / 2 + 124, 22, 190, 28, owned ? UI_COLORS.text : UI_COLORS.lock));
            UiKit.textLeft(card, row.role, -cardW / 2 + 124, -12, 190, 17, UI_COLORS.sub);
            if (!owned) {
                UiKit.icon(card, UI_SKINS.lock, cardW / 2 - 34, 30, 1);
                UiKit.textRight(card, meta.unlockShort(row.unlock), cardW / 2 - 14, -44, 210, 14, UI_COLORS.warn);
            } else if (meta.data.selectedChar === row.id) {
                UiKit.text(card, '出战中', cardW / 2 - 56, 34, 16, UI_COLORS.accent);
            }
            UiKit.tap(card, `char-${row.id}`, () => host.show('char', { focus: row.id }));
        }

        // 详情面板
        const panelH = 470;
        const panelY = gridTop - 4 * cardH - 3 * gap - 20 - panelH / 2;
        const panel = UiKit.box(root, 700, panelH, 0, panelY, UI_COLORS.panel, 245, 18);
        UiKit.iconFit(panel, current.ill, -235, 30, 190, 290);
        UiKit.bold(UiKit.text(panel, current.name, 110, 190, 34, 0xffffff));
        UiKit.text(panel, `${current.title} · ${current.role}`, 110, 152, 17, UI_COLORS.accent);
        UiKit.para(panel, current.desc, 110, 100, 400, 64, 17, UI_COLORS.sub, 'left');
        UiKit.para(
            panel,
            `生命 ${current.maxHp}　攻击 ${current.atk}　护甲 ${current.armor}\n移速 ${current.moveSpeed}　射程 ${current.weapon.range}　暴击 ${Math.round(current.critRate * 100)}%`,
            110, 20, 400, 76, 17, UI_COLORS.text, 'left',
        );
        UiKit.bold(UiKit.text(panel, `【${current.traitName}】`, 110, -48, 20, UI_COLORS.gold));
        UiKit.para(panel, current.traitDesc, 110, -94, 400, 58, 16, UI_COLORS.sub, 'left');
        UiKit.text(panel, Screens.weaponText(current), 0, -158, 16, UI_COLORS.sub);

        const owned = meta.ownsCharacter(current);
        if (owned) {
            const isSelected = meta.data.selectedChar === current.id;
            UiKit.button(panel, 'char-select', isSelected ? '已出战' : '设为出战', 0, -205, {
                w: 300, h: 60, size: 24,
                color: isSelected ? UI_COLORS.accent : 0xffffff,
                onTap: () => {
                    const r = meta.selectChar(current.id);
                    if (!r.ok) host.toast(r.reason || '选择失败');
                    else { Screens.dropPanel(root, 'home'); host.show('char', { focus: current.id }); }
                },
            });
        } else if (current.unlock.type === 'paid') {
            const price = current.unlock.price || 0;
            const cur = current.unlock.currency || 'chaojing';
            UiKit.button(panel, 'char-buy', `购买 ${price} ${CURRENCY_NAME[cur]}`, 0, -205, {
                w: 320, h: 60, size: 24, onTap: () => {
                    const r = meta.buyCharacter(current.id);
                    if (!r.ok) host.toast(r.reason || '购买失败');
                    else { host.toast(`已解锁 ${current.name}`); Screens.dropPanel(root, 'home'); host.show('char', { focus: current.id }); }
                },
            });
        } else {
            UiKit.text(panel, `解锁条件：${meta.unlockText(current.unlock)}`, 0, -205, 20, UI_COLORS.warn);
        }
    }

    // ───────── 关卡 ─────────

    private static layer (root: Node, host: ScreenHost, vis: { w: number; h: number }): void {
        const top = vis.h / 2;
        const meta = host.meta;
        Screens.backdrop(root, vis, 190);
        Screens.header(root, host, vis, '选择关卡', 'home');
        Screens.currencies(root, meta, top - 126, ['chaobi', 'xiyu']);

        const rows = host.cfg.table<RunRow>('run');
        const cardW = 700;
        const cardH = 150;
        const gap = 10;
        const listTop = top - 168;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const y = listTop - cardH / 2 - i * (cardH + gap);
            const unlocked = meta.isLayerUnlocked(row);
            const isCurrent = meta.data.selectedLayer === row.id;
            const card = UiKit.box(root, cardW, cardH, 0, y, unlocked ? UI_COLORS.panel : 0x101c26, 245, 16,
                isCurrent ? UI_COLORS.accent : UI_COLORS.line);
            UiKit.iconFit(card, row.bg, -255, 0, 170, 150);

            const left = -150;
            UiKit.bold(UiKit.textLeft(card, `第 ${row.index} 层 · ${row.name}${isCurrent ? ' · 当前' : ''}`, left, 60, 380, 26, unlocked ? 0xffffff : UI_COLORS.lock));
            UiKit.para(card, row.desc, left + 170, 22, 340, 42, 16, UI_COLORS.sub, 'left');

            const names: string[] = [];
            for (let k = 0; k < row.enemies.length; k++) {
                const e = host.cfg.find<EnemyRow>('enemy', row.enemies[k].id);
                if (e) names.push(e.name);
            }
            // 敌人名可能很长（第 3~5 层 7 种），给两行高度，不然会被截断
            UiKit.para(card, `撑 ${row.duration}s · ${names.join(' / ')}`, left + 170, -22, 340, 42, 14, UI_COLORS.sub, 'left');
            UiKit.textLeft(
                card,
                `通关 ${row.reward.clearCoins} 潮币 + ${row.reward.clearXiyu} 汐羽 · 击杀 ${row.reward.killCoins} 潮币`,
                left, -64, 340, 15, UI_COLORS.gold,
            );

            if (unlocked) {
                UiKit.button(card, `layer-go-${row.id}`, '出战', 262, 0, {
                    skin: UI_SKINS.btnMain, w: 140, h: 62, size: 24,
                    onTap: () => {
                        const r = meta.selectLayer(row.id);
                        if (!r.ok) { host.toast(r.reason || '未解锁'); return; }
                        host.startBattle(meta.selectedCharRow().id, row.id);
                    },
                });
            } else {
                UiKit.icon(card, UI_SKINS.lock, 262, 22, 1.2);
                UiKit.text(card, meta.unlockText(row.unlock), 262, -24, 15, UI_COLORS.warn);
            }
        }
        Screens.endlessEntry(root, host, listTop - rows.length * (cardH + gap) - 58);
    }

    // 无尽模式入口（第四包）：通关第 5 层解锁，纪录持久化在存档
    private static endlessEntry (root: Node, host: ScreenHost, y: number): void {
        const meta = host.meta;
        const best = meta.data.endlessBest;
        const card = UiKit.box(root, 700, 96, 0, y, meta.endlessUnlocked() ? UI_COLORS.panel : 0x101c26, 245, 16);
        UiKit.bold(UiKit.textLeft(card, '无尽模式 · 汐母遗骸', -320, 22, 380, 24, meta.endlessUnlocked() ? 0xffffff : UI_COLORS.lock));
        UiKit.textLeft(card, meta.endlessUnlocked()
            ? (best.wave > 0 ? `最佳纪录：第 ${best.wave} 波 · ${best.timeSec}s · 击杀 ${best.kills}` : '波次递增，撑得越久越好')
            : '通关第 5 层后解锁', -320, -20, 460, 16, UI_COLORS.sub);
        if (meta.endlessUnlocked()) {
            UiKit.button(card, 'layer-endless', '挑战', 262, 0, {
                skin: UI_SKINS.btnMain, w: 140, h: 62, size: 24,
                onTap: () => host.startBattle(meta.selectedCharRow().id, 'layer5', undefined, true),
            });
        } else {
            UiKit.icon(card, UI_SKINS.lock, 262, 0, 1.2);
        }
    }

    // ───────── 商城 ─────────

    private static shop (root: Node, host: ScreenHost, vis: { w: number; h: number }, arg: any): void {
        // 第五包重做（参考弹壳特攻队/弓箭传说商城）：天赋双列卡片 + 等级点阵 + 价格按钮三态；
        // 兑换商品卡（货币图标+数量、每日额度进度、按钮状态）；分类为分段药丸切换。
        // 红线不变：只消耗游戏内货币，无任何充值入口。
        const top = vis.h / 2;
        const meta = host.meta;
        const tab: 'talent' | 'exchange' = arg && arg.tab === 'exchange' ? 'exchange' : 'talent';
        Screens.backdrop(root, vis, 195);
        Screens.header(root, host, vis, '栖屿 · 贝娘的铺子');
        Screens.currencies(root, meta, top - 128, ['chaobi', 'xiyu', 'chaojing']);

        // 分段切换：容器药丸 + 选中段高亮
        const seg = UiKit.box(root, 460, 68, 0, top - 204, 0x0e2231, 255, 34, UI_COLORS.line);
        const segs: { id: string; label: string; key: 'talent' | 'exchange' }[] = [
            { id: 'tab-talent', label: '天赋强化', key: 'talent' },
            { id: 'tab-exchange', label: '货币兑换', key: 'exchange' },
        ];
        for (let i = 0; i < segs.length; i++) {
            const sg = segs[i];
            const x = i === 0 ? -112 : 112;
            const on = tab === sg.key;
            const cell = on
                ? UiKit.box(seg, 216, 56, x, 0, 0x1f8a70, 255, 28, UI_COLORS.accent)
                : UiKit.root(seg, sg.id, 216, 56);
            if (!on) cell.setPosition(x, 0, 0);
            const lb = UiKit.text(cell, sg.label, 0, 0, 23, on ? 0xffffff : UI_COLORS.sub);
            if (on) UiKit.bold(lb);
            UiKit.tap(cell, sg.id, () => host.show('shop', { tab: sg.key }));
        }

        const listTop = top - 256;
        if (tab === 'talent') {
            const rows = host.cfg.table<TalentRow>('talent');
            const cardW = 336;
            const cardH = 158;
            const gapX = 16;
            const gapY = 14;
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                const col = i % 2;
                const r = Math.floor(i / 2);
                const x = (col === 0 ? -1 : 1) * (cardW / 2 + gapX / 2);
                const y = listTop - cardH / 2 - r * (cardH + gapY);
                const lv = meta.talentLevel(row.id);
                const cost = meta.talentNextCost(row.id);
                const maxed = cost === null;
                const afford = !maxed && meta.data.coins >= (cost as number);
                const card = UiKit.box(root, cardW, cardH, x, y,
                    maxed ? 0x1d2b26 : UI_COLORS.panel, 248, 16,
                    maxed ? UI_COLORS.gold : UI_COLORS.line);
                // 天赋图标（第六包资产 uic_talent_icon_*；缺图退回首字徽记）
                const tIcon = UiKit.iconFit(card, `uic:uic_talent_icon_${row.id}`,
                    -cardW / 2 + 44, 38, 60, 60);
                if (!tIcon) {
                    UiKit.box(card, 56, 56, -cardW / 2 + 44, 38,
                        maxed ? 0x3a3220 : 0x17394a, 255, 14, maxed ? UI_COLORS.gold : UI_COLORS.accent);
                    UiKit.bold(UiKit.text(card, row.name.charAt(0), -cardW / 2 + 44, 38, 30,
                        maxed ? UI_COLORS.gold : UI_COLORS.accent));
                }
                UiKit.bold(UiKit.textLeft(card, row.name, -cardW / 2 + 84, 52, 160, 25, 0xffffff));
                UiKit.textRight(card, `Lv ${lv}/${row.maxLevel}`, cardW / 2 - 16, 52, 110, 18,
                    maxed ? UI_COLORS.gold : UI_COLORS.accent);
                UiKit.levelDots(card, -cardW / 2 + 92, 24, lv, row.maxLevel);
                UiKit.textLeft(card, lv > 0 ? `${row.desc}（当前共 ${lv} 级）` : row.desc,
                    -cardW / 2 + 20, -8, cardW - 40, 16, UI_COLORS.sub);
                // 价格按钮三态：可升级 / 潮币不足置灰（点按给出差额反馈）/ 已满级
                UiKit.actionButton(card, `talent-${row.id}`,
                    maxed ? '已满级' : (afford ? '升级' : '潮币不足'), 0, -52, {
                        w: cardW - 32, h: 52,
                        state: maxed ? 'maxed' : (afford ? 'primary' : 'disabled'),
                        sub: maxed ? undefined : `${cost} 潮币${afford ? '' : ` · 还差 ${(cost as number) - meta.data.coins}`}`,
                        size: 21,
                        onTap: () => {
                            const res = meta.buyTalent(row.id);
                            if (!res.ok) host.toast(res.reason || '升级失败');
                            else {
                                audio.play('cardChoose');
                                host.toast(`${row.name} → Lv ${meta.talentLevel(row.id)}`);
                                Screens.dropPanel(root, 'home');
                                host.show('shop', { tab: 'talent' });
                            }
                        },
                    });
            }
        } else {
            const rows = host.cfg.table<ShopRow>('shop');
            const cardH = 196;
            const gap = 18;
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                const y = listTop - cardH / 2 - i * (cardH + gap);
                const left = meta.exchangeLeft(row.id);
                const quotaOk = left >= row.toAmount;
                const afford = meta.currency(row.from) >= row.fromAmount;
                const card = UiKit.box(root, 660, cardH, 0, y, UI_COLORS.panel, 248, 18, UI_COLORS.line);
                UiKit.bold(UiKit.textLeft(card, row.name, -300, 66, 400, 25, 0xffffff));
                UiKit.textRight(card, `持有 ${meta.currency(row.from)} ${CURRENCY_NAME[row.from]}`,
                    300, 66, 260, 16, UI_COLORS.sub);
                // 兑换式：[图标 数量] → [图标 数量]
                const fromBox = UiKit.box(card, 210, 64, -185, 8, 0x0e2231, 255, 14, UI_COLORS.line);
                UiKit.iconFit(fromBox, (UI_SKINS.currency as any)[row.from], -62, 0, 44, 44);
                UiKit.bold(UiKit.text(fromBox, `${row.fromAmount}`, 28, 0, 26, 0xffffff));
                UiKit.bold(UiKit.text(card, '→', 0, 8, 34, UI_COLORS.accent));
                const toBox = UiKit.box(card, 210, 64, 185, 8, 0x14352b, 255, 14, UI_COLORS.accent);
                UiKit.iconFit(toBox, (UI_SKINS.currency as any)[row.to], -62, 0, 44, 44);
                UiKit.bold(UiKit.text(toBox, `${row.toAmount}`, 28, 0, 26, UI_COLORS.gold));
                // 每日额度进度
                UiKit.textLeft(card, `今日剩余 ${left} / ${row.dailyCap} ${CURRENCY_NAME[row.to]}`,
                    -300, -44, 360, 16, quotaOk ? UI_COLORS.sub : UI_COLORS.danger);
                UiKit.progressBar(card, -140, -72, 320, row.dailyCap > 0 ? left / row.dailyCap : 0,
                    quotaOk ? UI_COLORS.accent : UI_COLORS.danger);
                UiKit.actionButton(card, `exchange-${row.id}`,
                    !quotaOk ? '今日额度已满' : (afford ? '兑换' : `${CURRENCY_NAME[row.from]}不足`),
                    195, -58, {
                        w: 200, h: 58,
                        state: quotaOk && afford ? 'primary' : 'disabled',
                        size: 22,
                        onTap: () => {
                            const res = meta.exchange(row.id);
                            if (!res.ok) host.toast(res.reason || '兑换失败');
                            else {
                                audio.play('cardChoose');
                                host.toast(`获得 ${row.toAmount} ${CURRENCY_NAME[row.to]}`);
                                Screens.dropPanel(root, 'home');
                                Screens.dropPanel(root, 'gacha');
                                Screens.dropPanel(root, 'settings');
                                host.show('shop', { tab: 'exchange' });
                            }
                        },
                    });
            }
            UiKit.text(root, '兑换只消耗游戏内产出货币，每日额度次日重置',
                0, listTop - rows.length * (cardH + gap) - 36, 16, UI_COLORS.sub);
        }
    }

    // ───────── 羽匣抽奖（第四包）─────────
    // 红线：只消耗游戏内产出货币（抽奖券 / 汐羽），界面无任何充值入口。

    private static gacha (root: Node, host: ScreenHost, vis: { w: number; h: number }, arg: any): void {
        const top = vis.h / 2;
        const bottom = -vis.h / 2;
        const meta = host.meta;
        Screens.backdrop(root, vis, 190);
        Screens.header(root, host, vis, '羽匣');
        Screens.currencies(root, meta, top - 126, ['choujiangquan', 'xiyu', 'jinengcanye']);

        const pool = meta.gachaPool();
        const unlocked = meta.unlockedSkills();
        UiKit.text(root,
            `已解锁 ${unlocked.length}/${pool.length} · 保底进度 ${meta.data.gachaPity}/${GACHA.pity}（${GACHA.pity} 抽必出新技能）`,
            0, top - 172, 19, UI_COLORS.accent);
        UiKit.progressBar(root, 0, top - 198, 520, GACHA.pity > 0 ? meta.data.gachaPity / GACHA.pity : 0, UI_COLORS.gold);

        // 奖池格：4 列 × 4 行，已解锁亮显，未解锁压暗 + 锁
        const rarityColor: { [r: string]: number } = {
            common: 0x8fa8b3, rare: 0x5fb8d6, epic: 0xb07fe8, legend: UI_COLORS.gold,
        };
        const rarityName: { [r: string]: string } = { common: '普通', rare: '稀有', epic: '史诗', legend: '传说' };
        const cellW = 164;
        const cellH = 148;
        const gap = 12;
        const gridTop = top - 222;
        for (let i = 0; i < pool.length; i++) {
            const row = pool[i];
            const col = i % 4;
            const r = Math.floor(i / 4);
            const x = -((4 - 1) * (cellW + gap)) / 2 + col * (cellW + gap);
            const y = gridTop - cellH / 2 - r * (cellH + gap);
            const got = unlocked.indexOf(row.id) >= 0;
            const cell = UiKit.box(root, cellW, cellH, x, y, got ? UI_COLORS.panelLight : 0x101c26, 245, 14);
            UiKit.box(cell, cellW - 16, 5, 0, cellH / 2 - 10, rarityColor[row.rarity] || UI_COLORS.line, got ? 255 : 110, 2);
            UiKit.iconFit(cell, row.icon, 0, 26, 64, 64);
            if (!got) UiKit.icon(cell, UI_SKINS.lock, cellW / 2 - 26, cellH / 2 - 30, 0.8);
            UiKit.bold(UiKit.text(cell, row.name, 0, -28, 19, got ? 0xffffff : UI_COLORS.lock));
            UiKit.text(cell, `${rarityName[row.rarity] || row.rarity} · ${row.kind === 'active' ? '主动' : '被动'}${got ? ' · 已解锁' : ''}`,
                0, -56, 14, got ? UI_COLORS.accent : UI_COLORS.lock);
            UiKit.tap(cell, `gacha-cell-${row.id}`, () => host.toast(`${row.name}：${row.desc}`));
        }

        const gridBottom = gridTop - 4 * cellH - 3 * gap;
        // 结果区：抽完带 arg.result 重建本面板展示；没抽过显示规则
        const result = arg && arg.result ? (arg.result as GachaResult) : null;
        if (result && result.ok) {
            const parts: string[] = [];
            for (let i = 0; i < result.items.length; i++) {
                const it = result.items[i];
                if (it.skillId) {
                    const sk = host.cfg.find<SkillRow>('skill', it.skillId);
                    parts.push(`★ ${sk ? sk.name : it.skillId}${it.pity ? '（保底）' : ''}`);
                } else {
                    parts.push(`残页 +${it.compPages}`);
                }
            }
            UiKit.para(root, parts.join('　'), 0, gridBottom - 44, 700, 64, 19, UI_COLORS.gold, 'center');
        } else {
            UiKit.text(root,
                `每抽 ${Math.round(GACHA.unlockChance * 100)}% 解锁新技能，没出补偿 ${GACHA.compPages} 技能残页`,
                0, gridBottom - 36, 17, UI_COLORS.sub);
        }

        const costText = (n: number): string => {
            const c = meta.gachaCost(n);
            const parts: string[] = [];
            if (c.tickets > 0) parts.push(`${c.tickets} 抽奖券`);
            if (c.xiyu > 0) parts.push(`${c.xiyu} 汐羽`);
            return parts.join(' + ') || '免费';
        };
        const draw = (n: number): void => {
            const r = meta.drawGacha(n);
            if (!r.ok) { host.toast(r.reason || '抽奖失败'); return; }
            let hasNew = false;
            for (let i = 0; i < r.items.length; i++) if (r.items[i].skillId) hasNew = true;
            audio.play(hasNew ? 'cardRare' : 'cardChoose');
            Screens.dropPanel(root, 'home');
            Screens.dropPanel(root, 'settings');
            host.show('gacha', { result: r });
        };
        UiKit.actionButton(root, 'gacha-one', '单抽', -185, gridBottom - 128, {
            w: 330, h: 84, size: 26,
            state: meta.gachaCost(1).affordable ? 'primary' : 'disabled',
            sub: costText(1),
            onTap: () => draw(1),
        });
        UiKit.actionButton(root, 'gacha-ten', '十连', 185, gridBottom - 128, {
            w: 330, h: 84, size: 26,
            state: meta.gachaCost(10).affordable ? 'primary' : 'disabled',
            sub: costText(10),
            onTap: () => draw(10),
        });
        UiKit.text(root, '抽奖券与汐羽均由游戏内产出 · 羽匣不可付费', 0,
            bottom + TAB_BAR_H + TAB_SAFE_BOTTOM + 30, 15, UI_COLORS.lock);
    }

    // ───────── 设置（第四包）─────────

    private static settings (root: Node, host: ScreenHost, vis: { w: number; h: number }): void {
        const top = vis.h / 2;
        const bottom = -vis.h / 2;
        const meta = host.meta;
        const st = meta.data.settings;
        Screens.backdrop(root, vis, 190);
        Screens.header(root, host, vis, '设置');

        const panel = UiKit.box(root, 700, 760, 0, top - 130 - 380, UI_COLORS.panel, 245, 18);
        const rowX = -310;
        const ctlX = 190;
        let y = 322;
        const rowGap = 86;
        const applyAudio = (): void => audio.applyAudioSettings(meta.data.settings);

        // 音效开关 + 音量
        UiKit.bold(UiKit.textLeft(panel, '音效', rowX, y, 200, 24, UI_COLORS.text));
        UiKit.toggle(panel, 'set-sfx-on', ctlX + 60, y, st.sfxOn, (on) => {
            meta.updateSettings({ sfxOn: on });
            applyAudio();
            if (on) audio.play('uiClick');
        });
        y -= rowGap;
        UiKit.textLeft(panel, '音效音量', rowX, y, 200, 22, UI_COLORS.sub);
        const sfxVal = UiKit.text(panel, `${Math.round(st.sfxVolume * 100)}%`, ctlX + 128, y, 20, UI_COLORS.accent);
        UiKit.slider(panel, 'set-sfx-vol', ctlX - 40, y, 260, st.sfxVolume, {
            onChange: (v) => {
                const lb = sfxVal.getComponent(Label);
                if (lb) lb.string = `${Math.round(v * 100)}%`;
                audio.applyAudioSettings({
                    sfxOn: meta.data.settings.sfxOn, sfxVolume: v,
                    bgmOn: meta.data.settings.bgmOn, bgmVolume: meta.data.settings.bgmVolume,
                });
            },
            onCommit: (v) => { meta.updateSettings({ sfxVolume: v }); applyAudio(); audio.play('uiClick'); },
        });
        y -= rowGap;
        // BGM 开关 + 音量
        UiKit.bold(UiKit.textLeft(panel, '背景音乐', rowX, y, 200, 24, UI_COLORS.text));
        UiKit.toggle(panel, 'set-bgm-on', ctlX + 60, y, st.bgmOn, (on) => {
            meta.updateSettings({ bgmOn: on });
            applyAudio();
        });
        y -= rowGap;
        UiKit.textLeft(panel, '音乐音量', rowX, y, 200, 22, UI_COLORS.sub);
        const bgmVal = UiKit.text(panel, `${Math.round(st.bgmVolume * 100)}%`, ctlX + 128, y, 20, UI_COLORS.accent);
        UiKit.slider(panel, 'set-bgm-vol', ctlX - 40, y, 260, st.bgmVolume, {
            onChange: (v) => {
                const lb = bgmVal.getComponent(Label);
                if (lb) lb.string = `${Math.round(v * 100)}%`;
                audio.applyAudioSettings({
                    sfxOn: meta.data.settings.sfxOn, sfxVolume: meta.data.settings.sfxVolume,
                    bgmOn: meta.data.settings.bgmOn, bgmVolume: v,
                });
            },
            onCommit: (v) => { meta.updateSettings({ bgmVolume: v }); applyAudio(); },
        });
        y -= rowGap;
        // 震屏强度三档
        UiKit.textLeft(panel, '震屏强度', rowX, y, 200, 22, UI_COLORS.sub);
        const shakeNames = ['关', '弱', '标准'];
        const shakeBtns: Node[] = [];
        for (let i = 0; i < 3; i++) {
            const lv = i;
            const btn = UiKit.button(panel, `set-shake-${lv}`, shakeNames[lv], 30 + lv * 128, y, {
                skin: st.shakeLevel === lv ? UI_SKINS.tabOn : UI_SKINS.tabOff,
                w: 116, h: 54, size: 21,
                onTap: () => {
                    meta.updateSettings({ shakeLevel: lv });
                    host.show('settings', { rebuild: true });
                },
            });
            shakeBtns.push(btn);
        }
        y -= rowGap;
        // 视角缩放 1.0~1.8
        UiKit.textLeft(panel, '视角缩放', rowX, y, 200, 22, UI_COLORS.sub);
        const zoomVal = UiKit.text(panel, st.cameraZoom.toFixed(2) + '×', ctlX + 128, y, 20, UI_COLORS.accent);
        UiKit.slider(panel, 'set-zoom', ctlX - 40, y, 260, (st.cameraZoom - 1.0) / 0.8, {
            onChange: (v) => {
                const lb = zoomVal.getComponent(Label);
                if (lb) lb.string = (1.0 + v * 0.8).toFixed(2) + '×';
            },
            onCommit: (v) => meta.updateSettings({ cameraZoom: 1.0 + v * 0.8 }),
        });
        y -= rowGap;
        UiKit.textLeft(panel, '缩放与震屏在下一局战斗生效', rowX, y + 18, 620, 16, UI_COLORS.lock);

        // 存档管理
        const d = meta.data;
        const savePanel = UiKit.box(root, 700, 196, 0, bottom + TAB_BAR_H + TAB_SAFE_BOTTOM + 128, UI_COLORS.panel, 245, 18);
        UiKit.bold(UiKit.textLeft(savePanel, '存档', -310, 66, 200, 24, UI_COLORS.text));
        UiKit.para(savePanel,
            `潮币 ${d.coins} · 汐羽 ${d.xiyu} · 潮晶 ${d.crystal} · 抽奖券 ${d.tickets} · 残页 ${d.pages}
` +
            `已通关 ${d.cleared} 层 · 累计击杀 ${d.totalKills} · 总局数 ${d.runs} · 羽匣技能 ${meta.unlockedSkills().length}/${meta.gachaPool().length}（累计 ${d.gachaTotal} 抽）`,
            0, 8, 640, 64, 18, UI_COLORS.sub, 'left');
        UiKit.button(savePanel, 'set-reset', '重置存档', 215, -62, {
            skin: UI_SKINS.btnSmall, w: 200, h: 56, size: 21, color: UI_COLORS.danger,
            onTap: () => Screens.confirmReset(root, host, vis),
        });
        UiKit.textLeft(savePanel, `《汐翼》v${GAME_VERSION} · 存档格式 v${SAVE_VERSION}`, -310, -62, 460, 16, UI_COLORS.lock);
    }

    /** 重置存档二次确认浮层（盖在设置面板上，确认后全量刷新；设置偏好保留）。 */
    private static confirmReset (root: Node, host: ScreenHost, vis: { w: number; h: number }): void {
        const dim = UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, 190, 0);
        const panel = UiKit.box(dim, 560, 340, 0, 0, UI_COLORS.panel, 252, 20);
        UiKit.bold(UiKit.text(panel, '重置存档？', 0, 108, 32, UI_COLORS.danger));
        UiKit.para(panel, '货币、天赋、角色、通关进度与羽匣技能将全部清空，回到新存档。音量/缩放等设置偏好保留。此操作不可撤销。',
            0, 28, 480, 76, 18, UI_COLORS.text, 'center');
        UiKit.button(panel, 'set-reset-cancel', '取消', -140, -108, {
            skin: UI_SKINS.btnSub, w: 220, h: 66, size: 24,
            onTap: () => { UiKit.removeTapsUnder(dim); dim.destroy(); },
        });
        UiKit.button(panel, 'set-reset-confirm', '确认重置', 140, -108, {
            w: 220, h: 66, size: 24, color: UI_COLORS.danger,
            onTap: () => {
                host.meta.resetSave();
                audio.applyAudioSettings(host.meta.data.settings);
                host.toast('存档已重置');
                host.show('settings', { refreshAll: true });
            },
        });
    }

    /** 卡牌入场动画（第五包）：自下浮入 + 轻微放大，逐张错开 70ms。纯表现，不挡点击。 */
    private static cardEnter (card: Node, index: number): void {
        const p = card.position;
        card.setPosition(p.x, p.y - 46, 0);
        card.setScale(0.86, 0.86, 1);
        tween(card)
            .delay(index * 0.07)
            .to(0.26, { position: new Vec3(p.x, p.y, 0), scale: new Vec3(1, 1, 1) }, { easing: 'backOut' })
            .start();
    }

    // ───────── 暂停 ─────────

    static pause (parent: Node, host: ScreenHost): Node {
        UiKit.pruneTaps();
        const vis = Screen.visible();
        const root = UiKit.root(parent, 'screen-pause', vis.w, vis.h);
        UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, 175, 0);
        const panel = UiKit.box(root, 520, 470, 0, 0, UI_COLORS.panel, 250, 20);
        UiKit.bold(UiKit.text(panel, '暂停', 0, 165, 40, 0xffffff));
        UiKit.button(panel, 'pause-resume', '继续', 0, 70, {
            w: 300, h: 76, size: 28, onTap: () => host.resume(),
        });
        // 音效开关（第三包，第四包与设置页 sfxOn 同步落盘）：文案随状态刷新
        const muteBtn = UiKit.button(panel, 'pause-mute', host.meta.data.settings.sfxOn ? '音效：开' : '音效：关', 0, -25, {
            skin: UI_SKINS.btnSub, w: 300, h: 70, size: 24,
            onTap: () => {
                const on = !host.meta.data.settings.sfxOn;
                host.meta.updateSettings({ sfxOn: on });
                audio.applyAudioSettings(host.meta.data.settings);
                const label = muteBtn.children.find((c) => c.getComponent(Label));
                const lb = label ? label.getComponent(Label) : null;
                if (lb) lb.string = on ? '音效：开' : '音效：关';
                if (on) audio.play('uiClick');
            },
        });
        UiKit.button(panel, 'pause-quit', '放弃本局', 0, -125, {
            skin: UI_SKINS.btnSub, w: 300, h: 70, size: 24, onTap: () => host.quitBattle(),
        });
        return root;
    }

    // ───────── 局内：升级三选一 ─────────

    static levelUp (parent: Node, info: LevelUpInfo): Node {
        UiKit.pruneTaps();
        const vis = Screen.visible();
        const root = UiKit.root(parent, 'screen-levelup', vis.w, vis.h);
        UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, 185, 0);

        UiKit.bold(UiKit.text(root, `升级！Lv.${info.level}`, 0, 270, 40, UI_COLORS.gold));
        UiKit.text(root, '选择一项强化', 0, 218, 20, UI_COLORS.sub);

        const n = info.cards.length;
        for (let i = 0; i < n; i++) {
            const c = info.cards[i];
            const x = (i - (n - 1) / 2) * 224;
            const skin = c.kind === 'awake' ? CARD_SKIN_AWAKE : (CARD_SKIN[c.rarity] || CARD_SKIN.common);
            // 卡框贴图中心透明（只有边框），必须垫实色底板，否则透出战场
            const card = UiKit.box(root, 200, 280, x, 30, UI_COLORS.panel, 252, 18);
            UiKit.icon(card, skin, 0, 0, 1);
            if (c.icon) UiKit.iconFit(card, c.icon, 0, 74, 88, 88);
            UiKit.bold(UiKit.text(card, c.name, 0, 14, 20, 0xffffff));
            const tagColor = c.kind === 'awake' ? UI_COLORS.gold : (c.kind === 'new' ? UI_COLORS.accent : UI_COLORS.sub);
            UiKit.text(card, c.tag, 0, -14, 15, tagColor);
            UiKit.para(card, c.text, 0, -84, 176, 104, 14, UI_COLORS.text, 'center');
            UiKit.tap(card, 'lv-card-' + i, () => info.onChoose(i));
            Screens.cardEnter(card, i);
        }

        UiKit.button(root, 'lv-refresh', `刷新（剩 ${info.refreshesLeft} 次）`, -150, -220, {
            skin: UI_SKINS.btnSub, w: 260, h: 66, size: 22, onTap: () => info.onRefresh(),
        });
        UiKit.button(root, 'lv-skip', `跳过 +${info.skipCoins} 潮币`, 150, -220, {
            skin: UI_SKINS.btnSub, w: 260, h: 66, size: 22, onTap: () => info.onSkip(),
        });
        return root;
    }

    // ───────── 局内：休息房三选一（第四包） ─────────

    static restChoice (parent: Node, info: { options: { id: string; name: string; text: string }[]; onChoose (i: number): void }): Node {
        UiKit.pruneTaps();
        const vis = Screen.visible();
        const root = UiKit.root(parent, 'screen-rest', vis.w, vis.h);
        UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, 160, 0);
        UiKit.bold(UiKit.text(root, '篝火边小憩', 0, 250, 38, UI_COLORS.gold));
        UiKit.text(root, '选择一项休整（每堆篝火一次）', 0, 200, 20, UI_COLORS.sub);
        const n = info.options.length;
        for (let i = 0; i < n; i++) {
            const o = info.options[i];
            const x = (i - (n - 1) / 2) * 224;
            const card = UiKit.box(root, 200, 260, x, 20, UI_COLORS.panel, 250, 16);
            UiKit.bold(UiKit.text(card, o.name, 0, 70, 24, 0xffffff));
            UiKit.para(card, o.text, 0, -10, 176, 120, 16, UI_COLORS.text, 'center');
            UiKit.tap(card, 'rest-card-' + i, () => info.onChoose(i));
            Screens.cardEnter(card, i);
        }
        return root;
    }

    // ───────── 成就 / 每日任务（第六包）─────────

    private static achieve (root: Node, host: ScreenHost, vis: { w: number; h: number }): void {
        const top = vis.h / 2;
        const meta = host.meta;
        Screens.backdrop(root, vis, 200);
        Screens.header(root, host, vis, '成就与每日任务', 'home');
        Screens.currencies(root, meta, top - 130, ['chaobi', 'chaojing', 'choujiangquan']);

        let y = top - 200;
        UiKit.bold(UiKit.textLeft(root, '每日任务（次日重置）', -330, y, 400, 24, UI_COLORS.gold));
        y -= 34;
        const daily = host.cfg.table<DailyRow>('daily');
        for (let i = 0; i < daily.length; i++) {
            const row = daily[i];
            const prog = Math.min(meta.dailyProgress(row), row.target);
            const done = prog >= row.target;
            const claimed = meta.dailyClaimed(row.id);
            const card = UiKit.box(root, 680, 104, 0, y - 52, UI_COLORS.panel, 245, 16,
                claimed ? UI_COLORS.line : (done ? UI_COLORS.gold : UI_COLORS.line));
            UiKit.bold(UiKit.textLeft(card, row.name, -310, 26, 300, 23, claimed ? UI_COLORS.sub : 0xffffff));
            UiKit.textLeft(card, `${row.desc}（${prog}/${row.target}）`, -310, -8, 440, 17, UI_COLORS.sub);
            UiKit.progressBar(card, -95, -36, 430, row.target > 0 ? prog / row.target : 0);
            UiKit.actionButton(card, `daily-${row.id}`,
                claimed ? '已领取' : (done ? '领取' : '未达成'), 252, 0, {
                    w: 150, h: 64,
                    state: claimed ? 'maxed' : (done ? 'primary' : 'disabled'),
                    sub: `+${row.reward.amount} ${CURRENCY_NAME[row.reward.currency]}`,
                    size: 20,
                    onTap: () => {
                        const res = meta.claimDaily(row.id);
                        if (!res.ok) host.toast(res.reason || '领取失败');
                        else {
                            audio.play('cardChoose');
                            host.toast(`领取 +${row.reward.amount} ${CURRENCY_NAME[row.reward.currency]}`);
                            Screens.dropPanel(root, 'home');
                            host.show('achieve', { refresh: true });
                        }
                    },
                });
            y -= 122;
        }

        y -= 16;
        const achs = host.cfg.table<AchievementRow>('achievement');
        UiKit.bold(UiKit.textLeft(root, `成就（${meta.data.achievements.length}/${achs.length}）`, -330, y, 400, 24, UI_COLORS.gold));
        y -= 34;
        for (let i = 0; i < achs.length; i++) {
            const a = achs[i];
            const done = meta.achievementDone(a.id);
            const card = UiKit.box(root, 680, 84, 0, y - 42, done ? 0x1d2b26 : UI_COLORS.panel, 240, 14,
                done ? UI_COLORS.gold : UI_COLORS.line);
            UiKit.bold(UiKit.textLeft(card, done ? `✓ ${a.name}` : a.name, -310, 16, 320, 22,
                done ? UI_COLORS.gold : UI_COLORS.text));
            UiKit.textLeft(card, a.desc, -310, -18, 440, 17, UI_COLORS.sub);
            UiKit.textRight(card, done ? '已达成' : `奖励 ${a.rewardCrystal} 潮晶`, 310, 0, 200, 18,
                done ? UI_COLORS.accent : UI_COLORS.sub);
            y -= 98;
        }
    }

    // ───────── 结算 ─────────

    static result (parent: Node, host: ScreenHost, info: ResultInfo): Node {
        UiKit.pruneTaps();
        const vis = Screen.visible();
        const root = UiKit.root(parent, 'screen-result', vis.w, vis.h);
        UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, 175, 0);

        const panel = UiKit.box(root, 640, 560, 0, 40, UI_COLORS.panel, 250, 20);
        const cleared = info.outcome === 'timeout';
        UiKit.bold(UiKit.text(panel, cleared ? `撑过了第 ${info.run.index} 层 · ${info.run.name}` : '潮水吞没了你', 0, 210, 34, cleared ? 0x8dffb0 : UI_COLORS.danger));
        UiKit.text(panel, `击杀 ${info.kills}　等级 ${info.level}　用时 ${info.time.toFixed(1)}s`, 0, 152, 20, UI_COLORS.text);

        const s = info.settle;
        const gain: string[] = [`+${s.coins} 潮币`];
        if (s.xiyu > 0) gain.push(`+${s.xiyu} 汐羽`);
        if (s.crystal > 0) gain.push(`+${s.crystal} 潮晶`);
        UiKit.bold(UiKit.text(panel, gain.join('　'), 0, 84, 26, UI_COLORS.gold));

        let y = 26;
        if (info.endless) {
            UiKit.bold(UiKit.text(panel, `无尽模式：第 ${info.endless.wave} 波 · ${Math.floor(info.endless.timeSec)}s${info.endless.isBest ? ' · 新纪录！' : ''}`, 0, y, 22, UI_COLORS.gold));
            y -= 34;
            UiKit.text(panel, `最佳纪录：第 ${info.endless.best.wave} 波 · ${info.endless.best.timeSec}s · 击杀 ${info.endless.best.kills}`, 0, y, 18, UI_COLORS.sub);
            y -= 34;
        }
        if (s.firstClear) { UiKit.text(panel, `首次通关第 ${info.run.index} 层`, 0, y, 20, UI_COLORS.accent); y -= 34; }
        for (let i = 0; i < s.achievements.length; i++) {
            const a = host.cfg.find<AchievementRow>('achievement', s.achievements[i]);
            UiKit.text(panel, `成就达成：${a ? a.name : s.achievements[i]}`, 0, y, 20, UI_COLORS.accent);
            y -= 34;
        }
        for (let i = 0; i < s.characters.length; i++) {
            const c = host.cfg.find<PlayerRow>('player', s.characters[i]);
            UiKit.text(panel, `新角色解锁：${c ? c.name : s.characters[i]}`, 0, y, 20, UI_COLORS.accent);
            y -= 34;
        }
        if (!s.firstClear && !s.achievements.length && !s.characters.length) {
            UiKit.text(panel, cleared ? '潮币已入账' : '失败也有击杀奖励', 0, y, 18, UI_COLORS.sub);
            y -= 34;
        }
        // 下一目标（第六包）：最近的未达成成就 / 每日任务进度
        const achs = host.cfg.table<AchievementRow>('achievement');
        let nextGoal = '';
        for (let i = 0; i < achs.length && !nextGoal; i++) {
            if (!host.meta.achievementDone(achs[i].id)) nextGoal = `下一成就：${achs[i].name}（${achs[i].desc}）`;
        }
        const dailyRows = host.cfg.table<DailyRow>('daily');
        let claimable = 0;
        for (let i = 0; i < dailyRows.length; i++) {
            if (!host.meta.dailyClaimed(dailyRows[i].id)
                && host.meta.dailyProgress(dailyRows[i]) >= dailyRows[i].target) claimable++;
        }
        if (claimable > 0) nextGoal = `每日任务有 ${claimable} 个奖励可领（主页下方入口）`;
        if (nextGoal && y > -90) UiKit.text(panel, nextGoal, 0, y, 17, UI_COLORS.sub);

        if (info.nextLayerId) {
            UiKit.button(panel, 'result-next', '下一层', 0, -120, {
                w: 300, h: 76, size: 28, onTap: () => host.startBattle(info.charId, info.nextLayerId as string),
            });
        }
        UiKit.button(panel, 'result-again', '再来一次', -160, -210, {
            skin: UI_SKINS.btnSub, w: 240, h: 70, size: 24, onTap: () => host.startBattle(info.charId, info.run.id),
        });
        UiKit.button(panel, 'result-menu', '主菜单', 160, -210, {
            skin: UI_SKINS.btnSub, w: 240, h: 70, size: 24, onTap: () => host.show('home', { refreshAll: true }),
        });
        return root;
    }
}
