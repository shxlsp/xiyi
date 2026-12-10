// 局外界面：主菜单 / 角色 / 关卡 / 商城 / 结算。
//
// 每个界面都是「一次构建一棵节点树」，状态变化就整棵重建（界面节点少，重建比增量更新省心且不易错）。
// 所有可点区域都登记成热点（UiKit.tap），无头自测按热点坐标真实点击。
import { Node } from 'cc';
import { ConfigManager } from '../../data/ConfigManager';
import { AchievementRow, EnemyRow, PlayerRow, RunRow, ShopRow, TalentRow } from '../../data/tables';
import { CURRENCY_NAME, Meta, SettleResult } from '../../meta/Meta';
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

export type ScreenName = 'menu' | 'char' | 'layer' | 'shop';

export interface ScreenHost {
    cfg: ConfigManager;
    meta: Meta;
    /** 切到另一个界面 */
    show (name: ScreenName, arg?: any): void;
    /** 开一局 */
    startBattle (charId: string, layerId: string): void;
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
    static build (parent: Node, host: ScreenHost, name: ScreenName, arg: any): Node {
        UiKit.clearTaps();
        const vis = Screen.visible();
        const root = UiKit.root(parent, `screen-${name}`, vis.w, vis.h);
        if (name === 'menu') Screens.menu(root, host, vis);
        else if (name === 'char') Screens.character(root, host, vis, arg);
        else if (name === 'layer') Screens.layer(root, host, vis);
        else Screens.shop(root, host, vis, arg);
        return root;
    }

    // ───────── 公共部件 ─────────

    private static backdrop (root: Node, vis: { w: number; h: number }, dim: number): void {
        // 背景铺满（长屏会裁掉两侧一点，而不是上下留黑边）
        UiKit.iconCover(root, 'bg:qiyu', 0, 0, vis.w, vis.h);
        UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, dim, 0);
    }

    private static header (root: Node, host: ScreenHost, vis: { w: number; h: number }, title: string): void {
        const top = vis.h / 2;
        UiKit.bold(UiKit.text(root, title, 0, top - 62, 32, UI_COLORS.text));
        UiKit.button(root, 'back', '返回', -vis.w / 2 + 84, top - 62, {
            skin: UI_SKINS.btnSmall, w: 120, h: 56, size: 22, onTap: () => host.show('menu'),
        });
    }

    private static currencies (root: Node, meta: Meta, y: number, ids: ('chaobi' | 'xiyu' | 'chaojing' | 'chaosha')[]): void {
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

    // ───────── 主菜单 ─────────

    private static menu (root: Node, host: ScreenHost, vis: { w: number; h: number }): void {
        const top = vis.h / 2;
        const bottom = -vis.h / 2;
        Screens.backdrop(root, vis, 110);

        UiKit.bold(UiKit.text(root, '汐翼', 0, top - 220, 78, 0xffffff));
        UiKit.text(root, '秘境远征 · 肉鸽', 0, top - 300, 24, UI_COLORS.accent);
        Screens.currencies(root, host.meta, top - 70, ['chaobi', 'xiyu', 'chaojing']);

        const char = host.meta.selectedCharRow();
        const run = host.meta.selectedLayerRow();
        UiKit.button(root, 'go-layer', '开始游戏', 0, -40, {
            w: 420, h: 100, size: 34, onTap: () => host.show('layer'),
        });
        UiKit.button(root, 'go-char', '角色', 0, -170, {
            skin: UI_SKINS.btnSub, w: 320, h: 76, size: 28, onTap: () => host.show('char'),
        });
        UiKit.button(root, 'go-shop', '商城', 0, -270, {
            skin: UI_SKINS.btnSub, w: 320, h: 76, size: 28, onTap: () => host.show('shop'),
        });

        UiKit.text(root, `出战：${char.name} · 第 ${run.index} 层 ${run.name}`, 0, bottom + 150, 20, UI_COLORS.text);
        UiKit.text(root, `已通关 ${host.meta.data.cleared} 层 · 累计击杀 ${host.meta.data.totalKills}`, 0, bottom + 112, 17, UI_COLORS.sub);
        UiKit.text(root, '本地原型：技能 / 装备 / 抽奖 / 埋点待接入', 0, bottom + 60, 15, UI_COLORS.sub);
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
            const card = UiKit.box(root, cardW, cardH, x, y, selected ? UI_COLORS.panelLight : UI_COLORS.panel, 255, 14);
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
                    else host.show('char', { focus: current.id });
                },
            });
        } else if (current.unlock.type === 'paid') {
            const price = current.unlock.price || 0;
            const cur = current.unlock.currency || 'chaojing';
            UiKit.button(panel, 'char-buy', `购买 ${price} ${CURRENCY_NAME[cur]}`, 0, -205, {
                w: 320, h: 60, size: 24, onTap: () => {
                    const r = meta.buyCharacter(current.id);
                    if (!r.ok) host.toast(r.reason || '购买失败');
                    else { host.toast(`已解锁 ${current.name}`); host.show('char', { focus: current.id }); }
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
        Screens.header(root, host, vis, '选择关卡');
        Screens.currencies(root, meta, top - 126, ['chaobi', 'xiyu']);

        const rows = host.cfg.table<RunRow>('run');
        const cardW = 700;
        const cardH = 190;
        const gap = 14;
        const listTop = top - 168;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const y = listTop - cardH / 2 - i * (cardH + gap);
            const unlocked = meta.isLayerUnlocked(row);
            const card = UiKit.box(root, cardW, cardH, 0, y, unlocked ? UI_COLORS.panel : 0x101c26, 245, 16);
            UiKit.iconFit(card, row.bg, -255, 0, 170, 150);

            const left = -150;
            UiKit.bold(UiKit.textLeft(card, `第 ${row.index} 层 · ${row.name}`, left, 60, 340, 26, unlocked ? 0xffffff : UI_COLORS.lock));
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
    }

    // ───────── 商城 ─────────

    private static shop (root: Node, host: ScreenHost, vis: { w: number; h: number }, arg: any): void {
        const top = vis.h / 2;
        const bottom = -vis.h / 2;
        const meta = host.meta;
        const tab: 'talent' | 'exchange' = arg && arg.tab === 'exchange' ? 'exchange' : 'talent';
        Screens.backdrop(root, vis, 190);
        Screens.header(root, host, vis, '栖屿 · 贝娘的铺子');
        Screens.currencies(root, meta, top - 128, ['chaobi', 'xiyu', 'chaojing']);

        UiKit.button(root, 'tab-talent', '天赋', -110, top - 204, {
            skin: tab === 'talent' ? UI_SKINS.tabOn : UI_SKINS.tabOff, w: 180, h: 56, size: 24,
            onTap: () => host.show('shop', { tab: 'talent' }),
        });
        UiKit.button(root, 'tab-exchange', '兑换', 110, top - 204, {
            skin: tab === 'exchange' ? UI_SKINS.tabOn : UI_SKINS.tabOff, w: 180, h: 56, size: 24,
            onTap: () => host.show('shop', { tab: 'exchange' }),
        });

        const listTop = top - 252;
        if (tab === 'talent') {
            const rows = host.cfg.table<TalentRow>('talent');
            const rowH = 92;
            const gap = 8;
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                const y = listTop - rowH / 2 - i * (rowH + gap);
                const lv = meta.talentLevel(row.id);
                const cost = meta.talentNextCost(row.id);
                const item = UiKit.box(root, 700, rowH, 0, y, UI_COLORS.panel, 245, 12);
                UiKit.bold(UiKit.textLeft(item, row.name, -330, 20, 300, 22, 0xffffff));
                UiKit.para(item, row.desc, -330 + 210, -18, 420, 44, 15, UI_COLORS.sub, 'left');
                UiKit.text(item, `Lv ${lv}/${row.maxLevel}`, 120, 18, 18, lv >= row.maxLevel ? UI_COLORS.accent : UI_COLORS.text);
                UiKit.text(item, cost === null ? '已满级' : `${cost} 潮币`, 120, -18, 15, cost === null ? UI_COLORS.accent : UI_COLORS.gold);
                UiKit.button(item, `talent-${row.id}`, cost === null ? '满级' : '升级', 290, 0, {
                    skin: UI_SKINS.btnSmall, w: 110, h: 50, size: 20,
                    color: cost === null ? UI_COLORS.lock : 0xffffff,
                    onTap: () => {
                        const r = meta.buyTalent(row.id);
                        if (!r.ok) host.toast(r.reason || '升级失败');
                        else { host.toast(`${row.name} → Lv ${meta.talentLevel(row.id)}`); host.show('shop', { tab: 'talent' }); }
                    },
                });
            }
        } else {
            const rows = host.cfg.table<ShopRow>('shop');
            const rowH = 130;
            const gap = 16;
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                const y = listTop - rowH / 2 - i * (rowH + gap);
                const left = meta.exchangeLeft(row.id);
                const item = UiKit.box(root, 700, rowH, 0, y, UI_COLORS.panel, 245, 14);
                UiKit.bold(UiKit.textLeft(item, row.name, -330, 34, 420, 24, 0xffffff));
                UiKit.textLeft(item, `${row.fromAmount} ${CURRENCY_NAME[row.from]} → ${row.toAmount} ${CURRENCY_NAME[row.to]}`, -330, -4, 420, 18, UI_COLORS.gold);
                UiKit.textLeft(item, `今日剩余 ${left} / ${row.dailyCap} ${CURRENCY_NAME[row.to]}`, -330, -38, 420, 16, UI_COLORS.sub);
                UiKit.button(item, `exchange-${row.id}`, '兑换', 270, 0, {
                    skin: UI_SKINS.btnSmall, w: 130, h: 58, size: 22,
                    onTap: () => {
                        const r = meta.exchange(row.id);
                        if (!r.ok) host.toast(r.reason || '兑换失败');
                        else { host.toast(`获得 ${row.toAmount} ${CURRENCY_NAME[row.to]}`); host.show('shop', { tab: 'exchange' }); }
                    },
                });
            }
        }
        UiKit.text(root, '抽奖 / 装备 / 皮肤 / 内购：待接入', 0, bottom + 34, 15, UI_COLORS.lock);
    }

    // ───────── 暂停 ─────────

    static pause (parent: Node, host: ScreenHost): Node {
        UiKit.clearTaps();
        const vis = Screen.visible();
        const root = UiKit.root(parent, 'screen-pause', vis.w, vis.h);
        UiKit.box(root, vis.w, vis.h, 0, 0, UI_COLORS.bg, 175, 0);
        const panel = UiKit.box(root, 520, 380, 0, 0, UI_COLORS.panel, 250, 20);
        UiKit.bold(UiKit.text(panel, '暂停', 0, 120, 40, 0xffffff));
        UiKit.button(panel, 'pause-resume', '继续', 0, 20, {
            w: 300, h: 76, size: 28, onTap: () => host.resume(),
        });
        UiKit.button(panel, 'pause-quit', '放弃本局', 0, -90, {
            skin: UI_SKINS.btnSub, w: 300, h: 70, size: 24, onTap: () => host.quitBattle(),
        });
        return root;
    }

    // ───────── 局内：升级三选一 ─────────

    static levelUp (parent: Node, info: LevelUpInfo): Node {
        UiKit.clearTaps();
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
            const card = UiKit.icon(root, skin, x, 30, 1) || UiKit.box(root, 200, 280, x, 30, UI_COLORS.panel);
            if (c.icon) UiKit.iconFit(card, c.icon, 0, 74, 88, 88);
            UiKit.bold(UiKit.text(card, c.name, 0, 14, 20, 0xffffff));
            const tagColor = c.kind === 'awake' ? UI_COLORS.gold : (c.kind === 'new' ? UI_COLORS.accent : UI_COLORS.sub);
            UiKit.text(card, c.tag, 0, -14, 15, tagColor);
            UiKit.para(card, c.text, 0, -84, 176, 104, 14, UI_COLORS.text, 'center');
            UiKit.tap(card, 'lv-card-' + i, () => info.onChoose(i));
        }

        UiKit.button(root, 'lv-refresh', `刷新（剩 ${info.refreshesLeft} 次）`, -150, -220, {
            skin: UI_SKINS.btnSub, w: 260, h: 66, size: 22, onTap: () => info.onRefresh(),
        });
        UiKit.button(root, 'lv-skip', `跳过 +${info.skipCoins} 潮币`, 150, -220, {
            skin: UI_SKINS.btnSub, w: 260, h: 66, size: 22, onTap: () => info.onSkip(),
        });
        return root;
    }

    // ───────── 结算 ─────────

    static result (parent: Node, host: ScreenHost, info: ResultInfo): Node {
        UiKit.clearTaps();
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
        }

        if (info.nextLayerId) {
            UiKit.button(panel, 'result-next', '下一层', 0, -120, {
                w: 300, h: 76, size: 28, onTap: () => host.startBattle(info.charId, info.nextLayerId as string),
            });
        }
        UiKit.button(panel, 'result-again', '再来一次', -160, -210, {
            skin: UI_SKINS.btnSub, w: 240, h: 70, size: 24, onTap: () => host.startBattle(info.charId, info.run.id),
        });
        UiKit.button(panel, 'result-menu', '主菜单', 160, -210, {
            skin: UI_SKINS.btnSub, w: 240, h: 70, size: 24, onTap: () => host.show('menu'),
        });
        return root;
    }
}
