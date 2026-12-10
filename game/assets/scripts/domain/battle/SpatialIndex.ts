// 空间查询（工作流 B2）。
//
// 方案 4.6.2 的建议：P0 先用暴力 + 提前退出（先算距离平方），跑通后再上均匀网格；
// 网格是优化项不是架构项，但接口先留好，换网格时只改这一个文件。
//
// 当前规模：敌人 ≤ 18、子弹 ≤ 30，暴力完全够；上 60 敌人 + 230 子弹时再换网格。
import { Entity } from './Entity';
import { World } from './World';

export class SpatialIndex {
    private cells: Entity[] = [];

    /** 每步开始重建一次（敌人会动，索引只在本步内有效）。 */
    rebuild (world: World): void {
        this.cells.length = 0;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind === 'enemy' && e.alive) this.cells.push(e);
        }
    }

    /**
     * 圆-圆相交查询。r 是查询圆半径，目标半径取实体自己的。
     * 结果写进 out（复用数组，避免每步分配），返回 out。
     */
    queryCircle (x: number, y: number, r: number, out: Entity[]): Entity[] {
        out.length = 0;
        for (let i = 0; i < this.cells.length; i++) {
            const e = this.cells[i];
            const dx = e.x - x;
            const dy = e.y - y;
            const rr = r + e.radius;
            if (dx * dx + dy * dy <= rr * rr) out.push(e);
        }
        return out;
    }

    /** 最近的敌人（自动攻击索敌）。maxR 内没有就返回 null。 */
    nearest (x: number, y: number, maxR: number): Entity | null {
        let best: Entity | null = null;
        let bestD = maxR * maxR;
        for (let i = 0; i < this.cells.length; i++) {
            const e = this.cells[i];
            const dx = e.x - x;
            const dy = e.y - y;
            const d = dx * dx + dy * dy;
            if (d <= bestD) {
                bestD = d;
                best = e;
            }
        }
        return best;
    }

    count (): number {
        return this.cells.length;
    }
}
