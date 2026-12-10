// UI 文字：统一用系统字体建 Label。
//
// 字体口径（待 P0 拍板）：现在用系统字体栈，中文在 macOS / Windows / 抖音真机上都能出字；
// 但系统字体不保证风格统一，后面若要统一的字形，需要内嵌一份中文字体子集（只保留游戏用到的字）。
import { Color, Label, Layers, Node, UITransform } from 'cc';

/** 系统字体栈：按平台优先级回退，保证中文能出字 */
const FONT_STACK = 'PingFang SC, Microsoft YaHei, Noto Sans SC, Source Han Sans SC, sans-serif';

export interface LabelOpts {
    parent?: Node | null;
    x?: number;
    y?: number;
    size?: number;
    /** 0xRRGGBB */
    color?: number;
    align?: 'left' | 'center' | 'right';
}

export class Ui {
    /** 建一个文字节点（锚点居中，overflow=NONE 时尺寸随文字自动伸缩）。 */
    static label (text: string, o: LabelOpts = {}): Node {
        const node = new Node('label');
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        const size = o.size ?? 24;
        ut.setContentSize(0, Math.round(size * 1.4));
        const label = node.addComponent(Label);
        label.string = text;
        label.fontSize = size;
        label.lineHeight = Math.round(size * 1.3);
        label.useSystemFont = true;
        label.fontFamily = FONT_STACK;
        label.horizontalAlign = o.align === 'left'
            ? Label.HorizontalAlign.LEFT
            : o.align === 'right' ? Label.HorizontalAlign.RIGHT : Label.HorizontalAlign.CENTER;
        label.verticalAlign = Label.VerticalAlign.CENTER;
        const c = o.color ?? 0xffffff;
        label.color = new Color((c >> 16) & 255, (c >> 8) & 255, c & 255, 255);
        node.setPosition(o.x ?? 0, o.y ?? 0, 0);
        if (o.parent) o.parent.addChild(node);
        return node;
    }

    /** 改文字（节点由 Ui.label 创建）。 */
    static setText (node: Node | null, text: string): void {
        if (!node) return;
        const label = node.getComponent(Label);
        if (label) label.string = text;
    }
}
