// 飘字层：伤害数字 / 升级提示。池化 Label，超出时复用最老的（方案 4.6.5）。
//
// 颜色口径（方案 4.6.3 第 7 步）：普通白 / 暴击黄 / 背击橙 / 破绽蓝；玩家受击用红色。
import { Color, Label, Layers, Node, UIOpacity } from 'cc';
import { ObjectPool } from '../core/ObjectPool';
import { Ui } from '../core/Ui';

interface FloatItem {
    node: Node;
    label: Label;
    opacity: UIOpacity;
    t: number;
    life: number;
    x: number;
    y: number;
    rise: number;
    size: number;
}

export const FLOAT_COLORS = {
    normal: 0xffffff,
    crit: 0xffe066,
    back: 0xff9f43,
    exposed: 0x7fd6ff,
    hurt: 0xff5a5a,
    levelUp: 0x8dffb0,
};

export class FloatTextLayer {
    readonly node: Node;
    private pool: ObjectPool<FloatItem>;
    private active: FloatItem[] = [];
    private capacity: number;

    constructor (parent: Node, capacity = 40) {
        this.node = new Node('floats');
        parent.addChild(this.node);
        this.capacity = capacity;
        this.pool = new ObjectPool<FloatItem>(
            () => this.create(),
            (it) => {
                it.node.setPosition(0, -99999, 0);
                it.opacity.opacity = 255;
            },
        );
        this.pool.prewarm(Math.min(12, capacity));
    }

    private create (): FloatItem {
        const node = Ui.label('', { parent: this.node, x: 0, y: -99999, size: 20 });
        node.layer = Layers.Enum.UI_2D;
        const opacity = node.addComponent(UIOpacity);
        return {
            node,
            label: node.getComponent(Label) as Label,
            opacity,
            t: 0,
            life: 0,
            x: 0,
            y: 0,
            rise: 0,
            size: 20,
        };
    }

    show (text: string, x: number, y: number, color: number, size = 20, life = 0.7, rise = 46): void {
        if (this.active.length >= this.capacity) {
            // 超出上限：复用最老的一条
            const oldest = this.active.shift();
            if (oldest) this.pool.release(oldest);
        }
        const it = this.pool.acquire();
        it.label.string = text;
        it.label.fontSize = size;
        it.label.lineHeight = Math.round(size * 1.3);
        const c = new Color((color >> 16) & 255, (color >> 8) & 255, color & 255, 255);
        it.label.color = c;
        it.t = 0;
        it.life = life;
        it.x = x;
        it.y = y;
        it.rise = rise;
        it.size = size;
        it.opacity.opacity = 255;
        it.node.setPosition(x, y, 0);
        this.active.push(it);
    }

    tick (dt: number): void {
        const list = this.active;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            it.t += dt;
            if (it.t >= it.life) {
                this.pool.release(it);
                continue;
            }
            const k = it.t / it.life;
            it.node.setPosition(it.x, it.y + it.rise * k, 0);
            it.opacity.opacity = k < 0.6 ? 255 : Math.round(255 * (1 - (k - 0.6) / 0.4));
            list[w++] = it;
        }
        list.length = w;
    }

    destroy (): void {
        this.node.destroy();
    }
}
