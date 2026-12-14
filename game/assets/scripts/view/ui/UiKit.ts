// UI 搭建工具：所有界面都用代码搭（方案 13 章的界面清单先落地主菜单 / 角色 / 关卡 / 商城 / 结算）。
//
// 口径：
//   · 底板一律用 Graphics 画圆角矩形——不依赖具体贴图尺寸，换皮肤时只改颜色常量。
//   · 按钮 / 图标 / 立绘用清单里的贴图（Res.sprite），缺资产时退回纯色底板，不静默消失。
//   · 每个可点区域都登记成「热点」，调试桥把热点世界坐标吐给无头自测，脚本按坐标真实点击。
import { Color, EventTouch, Graphics, Label, Layers, Node, UITransform, Vec3 } from 'cc';
import { audio } from '../../core/AudioService';
import { Res } from '../../core/Res';
import { Ui } from '../../core/Ui';

export interface TapEntry {
    id: string;
    node: Node;
}

/** 当前界面上的可点区域（每次重建界面时清空） */
const TAPS: TapEntry[] = [];

export const UI_COLORS = {
    bg: 0x0b1a24,
    panel: 0x13293a,
    panelLight: 0x1c3a4f,
    line: 0x2f5a73,
    text: 0xe8f1f2,
    sub: 0x9fb8c2,
    accent: 0x5fd6c4,
    warn: 0xffb35a,
    danger: 0xff7a7a,
    gold: 0xffd66b,
    lock: 0x6b7f8a,
};

export const UI_SKINS = {
    btnMain: 'uic:uic_btn_main_normal',
    btnSub: 'uic:uic_btn_sub_normal',
    btnSmall: 'uic:uic_btn_small_normal',
    lock: 'uic:uic_lock',
    navBar: 'uic:uic_nav_bar',
    // 实测图集：uic_tab_normal 是亮青色（均值 52,131,139），uic_tab_down 是深色（12,35,59）。
    // 亮色读起来就是「当前页」，所以选中用 normal、未选中用 down（与资产命名相反，以实测为准）。
    tabOn: 'uic:uic_tab_normal',
    tabOff: 'uic:uic_tab_down',
    close: 'uic:uic_dialog_close_normal',
    /**
     * 底部 tab 图标键位（第四包预留，美术后补）。
     * ⚠️ 资产未进清单前不要加进 uiSkinList（loadArt 会因缺资产抛错）；
     *    tab 栏用 UiKit.iconFit 试探，缺图时退回文字+色块，补图后自动生效。
     */
    tabIcon: {
        char: 'uic:uic_tab_icon_char',
        shop: 'uic:uic_tab_icon_shop',
        home: 'uic:uic_tab_icon_home',
        gacha: 'uic:uic_tab_icon_gacha',
        settings: 'uic:uic_tab_icon_settings',
    },
    arrowLeft: 'uic:uic_arrow_left',
    currency: {
        chaobi: 'icon:currency_chaobi',
        xiyu: 'icon:currency_xiyu',
        chaosha: 'icon:currency_chaosha',
        jinengcanye: 'icon:currency_jinengcanye',
        chaojing: 'icon:currency_chaojing',
        choujiangquan: 'icon:currency_choujiangquan',
    },
};

export class UiKit {
    static clearTaps (): void {
        TAPS.length = 0;
    }

    /** 当前界面上的热点（世界坐标），调试桥与自测用。缓存面板隐藏时其热点不算。 */
    static taps (): { id: string; x: number; y: number }[] {
        UiKit.pruneTaps();
        const out: { id: string; x: number; y: number }[] = [];
        for (let i = 0; i < TAPS.length; i++) {
            const t = TAPS[i];
            if (!t.node.activeInHierarchy) continue;
            const p = t.node.getWorldPosition();
            out.push({ id: t.id, x: p.x, y: p.y });
        }
        return out;
    }

    /** 清掉已销毁节点的热点登记（面板重建 / 浮层关闭后调用）。 */
    static pruneTaps (): void {
        for (let i = TAPS.length - 1; i >= 0; i--) {
            if (!TAPS[i].node || !TAPS[i].node.isValid) TAPS.splice(i, 1);
        }
    }

    /** 移除某棵子树下的全部热点登记（面板销毁前调用，避免旧热点残留）。 */
    static removeTapsUnder (root: Node): void {
        for (let i = TAPS.length - 1; i >= 0; i--) {
            let n: Node | null = TAPS[i].node;
            while (n) {
                if (n === root) { TAPS.splice(i, 1); break; }
                n = n.parent;
            }
        }
    }

    /** 只登记热点不绑点击（滑杆等自带触摸处理的控件用）。 */
    static registerTap (node: Node, id: string): void {
        TAPS.push({ id, node });
    }

    /** 全屏容器（原点 = 屏幕中心）。 */
    static root (parent: Node, name: string, w: number, h: number): Node {
        const node = new Node(name);
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        ut.setContentSize(w, h);
        parent.addChild(node);
        return node;
    }

    /** 圆角底板。strokeColor 不传用默认描边，传 -1 不描边。 */
    static box (parent: Node, w: number, h: number, x: number, y: number, color: number, alpha = 255, radius = 14, strokeColor?: number): Node {
        const node = new Node('box');
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        ut.setContentSize(w, h);
        const g = node.addComponent(Graphics);
        g.fillColor = new Color((color >> 16) & 255, (color >> 8) & 255, color & 255, alpha);
        g.roundRect(-w / 2, -h / 2, w, h, radius);
        g.fill();
        if (alpha >= 255 && strokeColor !== -1) {
            const sc = strokeColor === undefined ? UI_COLORS.line : strokeColor;
            g.strokeColor = new Color((sc >> 16) & 255, (sc >> 8) & 255, sc & 255, 255);
            g.lineWidth = 2;
            g.roundRect(-w / 2, -h / 2, w, h, radius);
            g.stroke();
        }
        node.setPosition(x, y, 0);
        parent.addChild(node);
        return node;
    }

    /**
     * 状态按钮（第五包，商城三态用）：纯 Graphics 药丸，不依赖贴图尺寸。
     * state: primary=可点（青绿高亮）/ disabled=置灰（仍可点，给出不足反馈）/ maxed=满级（金边）。
     * sub 为按钮内第二行小字（如价格），不传则单行居中。
     */
    static actionButton (parent: Node, id: string, text: string, x: number, y: number, opts: {
        w: number; h: number;
        state: 'primary' | 'disabled' | 'maxed';
        sub?: string;
        size?: number;
        onTap: () => void;
    }): Node {
        const bg = opts.state === 'primary' ? 0x1f8a70 : (opts.state === 'maxed' ? 0x3a3220 : 0x24333d);
        const stroke = opts.state === 'primary' ? UI_COLORS.accent : (opts.state === 'maxed' ? UI_COLORS.gold : 0x3d4f5a);
        const node = UiKit.box(parent, opts.w, opts.h, x, y, bg, 255, Math.min(18, opts.h / 2), stroke);
        const mainColor = opts.state === 'disabled' ? UI_COLORS.lock : 0xffffff;
        if (opts.sub) {
            UiKit.bold(UiKit.text(node, text, 0, opts.h * 0.18, opts.size || 22, mainColor));
            UiKit.text(node, opts.sub, 0, -opts.h * 0.24, 16,
                opts.state === 'primary' ? UI_COLORS.gold : UI_COLORS.lock);
        } else {
            UiKit.bold(UiKit.text(node, text, 0, 0, opts.size || 22, mainColor));
        }
        UiKit.tap(node, id, opts.onTap);
        return node;
    }

    /** 等级点阵：max 个点，前 lv 个亮（天赋卡用；max 大时自动缩小点距）。 */
    static levelDots (parent: Node, x: number, y: number, lv: number, max: number): void {
        const gap = max > 6 ? 17 : 22;
        const r = max > 6 ? 6 : 8;
        for (let i = 0; i < max; i++) {
            UiKit.box(parent, r * 2, r * 2, x + i * gap, y,
                i < lv ? UI_COLORS.accent : 0x2a3f4d, 255, r, i < lv ? UI_COLORS.accent : 0x3d5a6b);
        }
    }

    /** 横向进度条（额度/保底等）：ratio 0~1。 */
    static progressBar (parent: Node, x: number, y: number, w: number, ratio: number, color = UI_COLORS.accent): void {
        UiKit.box(parent, w, 12, x, y, 0x0e2231, 255, 6, 0x2f5a73);
        const fw = Math.max(0, Math.min(1, ratio)) * (w - 4);
        if (fw > 8) UiKit.box(parent, fw, 8, x - (w - 4) / 2 + fw / 2, y, color, 255, 4, -1);
    }

    static text (parent: Node, text: string, x: number, y: number, size = 24, color = UI_COLORS.text, align: 'left' | 'center' | 'right' = 'center'): Node {
        return Ui.label(text, { parent, x, y, size, color, align });
    }

    /** 加粗文字。 */
    static bold (node: Node): Node {
        const label = node.getComponent(Label);
        if (label) label.isBold = true;
        return node;
    }

    /** 固定宽高的自动换行文字（超出部分截断）。 */
    static para (parent: Node, text: string, x: number, y: number, w: number, h: number, size = 18, color = UI_COLORS.sub, align: 'left' | 'center' | 'right' = 'left'): Node {
        const node = Ui.label(text, { parent, x, y, size, color, align });
        const label = node.getComponent(Label);
        const ut = node.getComponent(UITransform);
        if (label && ut) {
            label.overflow = Label.Overflow.CLAMP;
            label.enableWrapText = true;
            label.lineHeight = Math.round(size * 1.35);
            ut.setContentSize(w, h);
        }
        return node;
    }

    /** 左对齐单行文字：leftX 是文字左边缘，w 是文本框宽度。 */
    static textLeft (parent: Node, text: string, leftX: number, y: number, w: number, size = 20, color = UI_COLORS.text): Node {
        return UiKit.para(parent, text, leftX + w / 2, y, w, Math.round(size * 1.5), size, color, 'left');
    }

    /** 右对齐单行文字：rightX 是文字右边缘，w 是文本框宽度。 */
    static textRight (parent: Node, text: string, rightX: number, y: number, w: number, size = 20, color = UI_COLORS.text): Node {
        return UiKit.para(parent, text, rightX - w / 2, y, w, Math.round(size * 1.5), size, color, 'right');
    }

    /** 铺满目标区域（按更大的缩放比裁掉溢出部分），背景图用；不会留黑边。 */
    static iconCover (parent: Node, skin: string, x: number, y: number, w: number, h: number): Node | null {
        const asset = Res.assetBySkin(skin);
        if (!asset || !asset.frames.length) return null;
        const f = asset.frames[0].rect;
        const scale = Math.max(w / f.w, h / f.h);
        return UiKit.icon(parent, skin, x, y, scale);
    }

    /** 贴图节点（清单里没有就返回 null，由调用方决定兜底）。 */
    static icon (parent: Node, skin: string, x: number, y: number, scale = 1): Node | null {
        const asset = Res.assetBySkin(skin);
        const frame = asset ? Res.firstFrameName(asset) : null;
        if (!frame) return null;
        const node = Res.sprite(frame, parent, x, y, scale);
        return node;
    }

    /** 贴图按目标宽高缩放（保持比例，取宽高里更紧的那个）。 */
    static iconFit (parent: Node, skin: string, x: number, y: number, maxW: number, maxH: number): Node | null {
        const asset = Res.assetBySkin(skin);
        if (!asset || !asset.frames.length) return null;
        const f = asset.frames[0].rect;
        const scale = Math.min(maxW / f.w, maxH / f.h);
        return UiKit.icon(parent, skin, x, y, scale);
    }

    /** 按钮：贴图底 + 文字；登记成热点。 */
    static button (parent: Node, id: string, text: string, x: number, y: number, opts: {
        skin?: string;
        w?: number;
        h?: number;
        size?: number;
        color?: number;
        onTap: () => void;
    }): Node {
        const skin = opts.skin || UI_SKINS.btnMain;
        const asset = Res.assetBySkin(skin);
        const frame = asset ? Res.firstFrameName(asset) : null;
        let node: Node;
        if (frame && asset) {
            const f = asset.frames[0].rect;
            const w = opts.w || f.w;
            const h = opts.h || f.h;
            const scale = Math.min(w / f.w, h / f.h);
            // 只缩放不改内容尺寸：改了会把贴图拉伸变形
            node = Res.sprite(frame, parent, x, y, scale) as Node;
        } else {
            node = UiKit.box(parent, opts.w || 240, opts.h || 80, x, y, UI_COLORS.panelLight);
        }
        UiKit.text(node, text, 0, 0, opts.size || 26, opts.color ?? 0xffffff);
        UiKit.tap(node, id, opts.onTap);
        return node;
    }

    /** 绑定点击并登记热点（第三包：点击音 + 顺带解锁 AudioContext）。 */
    static tap (node: Node, id: string, fn: () => void): void {
        node.on(Node.EventType.TOUCH_END, () => {
            audio.unlock();
            audio.play('uiClick');
            fn();
        });
        TAPS.push({ id, node });
    }

    /**
     * 滑杆（设置页用）：value 为 0~1 归一值。
     * onChange 拖动中实时回调（应用音量等），onCommit 松手回调（落盘，避免拖动中频繁写存档）。
     */
    static slider (parent: Node, id: string, x: number, y: number, w: number, value: number, opts: {
        onChange (v: number): void;
        onCommit?: (v: number) => void;
    }): Node {
        const node = new Node('slider-' + id);
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        ut.setContentSize(w, 56);
        node.setPosition(x, y, 0);
        parent.addChild(node);

        UiKit.box(node, w, 12, 0, 0, UI_COLORS.panelLight, 255, 6);
        const fill = UiKit.box(node, w, 12, 0, 0, UI_COLORS.accent, 255, 6);
        const knob = UiKit.box(node, 34, 34, 0, 0, 0xffffff, 255, 17);
        let v = Math.max(0, Math.min(1, value));
        const layout = (): void => {
            fill.setScale(Math.max(0.001, v), 1, 1);
            fill.setPosition(-w / 2 + (w * v) / 2, 0, 0);
            knob.setPosition(-w / 2 + w * v, 0, 0);
        };
        layout();

        const fromTouch = (e: EventTouch): void => {
            const loc = e.getUILocation();
            const local = ut.convertToNodeSpaceAR(new Vec3(loc.x, loc.y, 0));
            v = Math.max(0, Math.min(1, (local.x + w / 2) / w));
            layout();
            opts.onChange(v);
        };
        node.on(Node.EventType.TOUCH_START, (e: EventTouch) => { audio.unlock(); fromTouch(e); });
        node.on(Node.EventType.TOUCH_MOVE, fromTouch);
        node.on(Node.EventType.TOUCH_END, () => { if (opts.onCommit) opts.onCommit(v); });
        node.on(Node.EventType.TOUCH_CANCEL, () => { if (opts.onCommit) opts.onCommit(v); });
        UiKit.registerTap(node, id);
        return node;
    }

    /** 开关（设置页用）：药丸底 + 滑块 + 开/关文字，内部状态自维护。 */
    static toggle (parent: Node, id: string, x: number, y: number, on: boolean, onChange: (on: boolean) => void): Node {
        const node = UiKit.box(parent, 118, 52, x, y, UI_COLORS.panelLight, 255, 26);
        const onBg = UiKit.box(node, 118, 52, 0, 0, UI_COLORS.accent, 255, 26);
        const knob = UiKit.box(node, 42, 42, 0, 0, 0xffffff, 255, 21);
        const label = UiKit.text(node, '', 0, 0, 19, 0xffffff);
        const lb = label.getComponent(Label);
        let state = on;
        const layout = (): void => {
            onBg.active = state;
            knob.setPosition(state ? 33 : -33, 0, 0);
            label.setPosition(state ? -22 : 22, 0, 0);
            if (lb) lb.string = state ? '开' : '关';
        };
        layout();
        UiKit.tap(node, id, () => {
            state = !state;
            layout();
            onChange(state);
        });
        return node;
    }

    /** 顶部货币条。 */
    static currencyBar (parent: Node, x: number, y: number, items: { skin: string; value: string }[]): Node {
        const node = UiKit.box(parent, items.length * 150 + 20, 52, x, y, UI_COLORS.bg, 170, 26);
        for (let i = 0; i < items.length; i++) {
            const cx = -((items.length - 1) * 150) / 2 + i * 150;
            UiKit.icon(node, items[i].skin, cx - 50, 0, 0.5);
            UiKit.textLeft(node, items[i].value, cx - 28, 0, 96, 20, UI_COLORS.text);
        }
        return node;
    }
}
