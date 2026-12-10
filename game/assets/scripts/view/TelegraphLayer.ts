// 预警与区域表现层：把 world.telegraphs 画出来（红圈 / 长条 / 扇形 / 毒雾区 / 安全区）。
//
// GDD 4.4：所有会掉血的招式必须先有预警。这里只读领域数据，不改它。
// 画法（GDD 4.4 的读法）：
//   · 底色半透明填充 + 亮边，提示「这里会掉血」
//   · 内部一圈从 0 长到满的进度（走满即结算），玩家能读出「还有多久」
//   · 持续区域（毒雾 / 安全区）不画进度圈，改成脉动描边
import { Color, Graphics, Node } from 'cc';
import type { Telegraph } from '../domain/battle/systems/TelegraphSystem';
import type { World } from '../domain/battle/World';

const COLORS = {
    red: [255, 74, 74],
    green: [90, 255, 138],
    white: [235, 245, 255],
};

export class TelegraphLayer {
    readonly node: Node;
    private g: Graphics;
    private t = 0;

    constructor (parent: Node) {
        this.node = new Node('telegraphs');
        parent.addChild(this.node);
        const shape = new Node('shapes');
        this.node.addChild(shape);
        this.g = shape.addComponent(Graphics);
    }

    sync (world: World, dt: number): void {
        this.t += dt;
        const g = this.g;
        g.clear();
        const list = world.telegraphs;
        for (let i = 0; i < list.length; i++) this.draw(g, list[i]);
    }

    private draw (g: Graphics, tg: Telegraph): void {
        const c = COLORS[tg.color];
        const p = tg.warn > 0 ? Math.min(1, tg.t / tg.warn) : 1;
        const fired = tg.fired;
        const pulse = fired ? 0.75 + 0.25 * Math.sin(this.t * 9) : 1;
        const fillA = fired ? Math.round(46 * pulse) : Math.round(36 + 44 * p);
        const lineA = fired ? Math.round(230 * pulse) : 235;

        if (tg.shape === 'circle') {
            g.fillColor = new Color(c[0], c[1], c[2], fillA);
            g.circle(tg.x, tg.y, tg.r);
            g.fill();
            g.strokeColor = new Color(c[0], c[1], c[2], lineA);
            g.lineWidth = 4;
            g.circle(tg.x, tg.y, tg.r);
            g.stroke();
            if (!fired) {
                g.fillColor = new Color(c[0], c[1], c[2], Math.round(60 + 90 * p));
                g.circle(tg.x, tg.y, Math.max(2, tg.r * p));
                g.fill();
            }
            return;
        }

        if (tg.shape === 'bar') {
            const cs = Math.cos(tg.ang);
            const sn = Math.sin(tg.ang);
            const hw = tg.width / 2;
            // 四个角
            const x0 = tg.x - sn * hw;
            const y0 = tg.y + cs * hw;
            const x1 = tg.x + sn * hw;
            const y1 = tg.y - cs * hw;
            const x2 = x1 + cs * tg.len;
            const y2 = y1 + sn * tg.len;
            const x3 = x0 + cs * tg.len;
            const y3 = y0 + sn * tg.len;
            g.fillColor = new Color(c[0], c[1], c[2], fillA);
            g.moveTo(x0, y0);
            g.lineTo(x1, y1);
            g.lineTo(x2, y2);
            g.lineTo(x3, y3);
            g.close();
            g.fill();
            g.strokeColor = new Color(c[0], c[1], c[2], lineA);
            g.lineWidth = 4;
            g.moveTo(x0, y0);
            g.lineTo(x1, y1);
            g.lineTo(x2, y2);
            g.lineTo(x3, y3);
            g.close();
            g.stroke();
            if (!fired) {
                // 进度：从起点长到满长
                const len = tg.len * p;
                g.fillColor = new Color(c[0], c[1], c[2], Math.round(70 + 90 * p));
                g.moveTo(x0, y0);
                g.lineTo(x1, y1);
                g.lineTo(x1 + cs * len, y1 + sn * len);
                g.lineTo(x0 + cs * len, y0 + sn * len);
                g.close();
                g.fill();
            }
            return;
        }

        // arc 扇形
        const a0 = tg.ang - tg.arc;
        const a1 = tg.ang + tg.arc;
        g.fillColor = new Color(c[0], c[1], c[2], fillA);
        g.moveTo(tg.x, tg.y);
        g.arc(tg.x, tg.y, tg.r, a0, a1, false);
        g.close();
        g.fill();
        g.strokeColor = new Color(c[0], c[1], c[2], lineA);
        g.lineWidth = 4;
        g.moveTo(tg.x, tg.y);
        g.arc(tg.x, tg.y, tg.r, a0, a1, false);
        g.close();
        g.stroke();
        if (!fired) {
            g.fillColor = new Color(c[0], c[1], c[2], Math.round(70 + 90 * p));
            g.moveTo(tg.x, tg.y);
            g.arc(tg.x, tg.y, Math.max(2, tg.r * p), a0, a1, false);
            g.close();
            g.fill();
        }
    }

    destroy (): void {
        this.node.destroy();
    }
}
