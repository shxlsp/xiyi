// UI 搭建工具：所有界面都用代码搭（方案 13 章的界面清单先落地主菜单 / 角色 / 关卡 / 商城 / 结算）。
//
// 口径：
//   · 底板一律用 Graphics 画圆角矩形——不依赖具体贴图尺寸，换皮肤时只改颜色常量。
//   · 按钮 / 图标 / 立绘用清单里的贴图（Res.sprite），缺资产时退回纯色底板，不静默消失。
//   · 每个可点区域都登记成「热点」，调试桥把热点世界坐标吐给无头自测，脚本按坐标真实点击。
import { Color, Graphics, Label, Layers, Node, UITransform } from 'cc';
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

    /** 当前界面上的热点（世界坐标），调试桥与自测用。 */
    static taps (): { id: string; x: number; y: number }[] {
        const out: { id: string; x: number; y: number }[] = [];
        for (let i = 0; i < TAPS.length; i++) {
            const t = TAPS[i];
            if (!t.node || !t.node.isValid) continue;
            const p = t.node.getWorldPosition();
            out.push({ id: t.id, x: p.x, y: p.y });
        }
        return out;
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

    /** 圆角底板。 */
    static box (parent: Node, w: number, h: number, x: number, y: number, color: number, alpha = 255, radius = 14): Node {
        const node = new Node('box');
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        ut.setContentSize(w, h);
        const g = node.addComponent(Graphics);
        g.fillColor = new Color((color >> 16) & 255, (color >> 8) & 255, color & 255, alpha);
        g.roundRect(-w / 2, -h / 2, w, h, radius);
        g.fill();
        if (alpha >= 255) {
            g.strokeColor = new Color(47, 90, 115, 255);
            g.lineWidth = 2;
            g.roundRect(-w / 2, -h / 2, w, h, radius);
            g.stroke();
        }
        node.setPosition(x, y, 0);
        parent.addChild(node);
        return node;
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

    /** 绑定点击并登记热点。 */
    static tap (node: Node, id: string, fn: () => void): void {
        node.on(Node.EventType.TOUCH_END, () => fn());
        TAPS.push({ id, node });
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
