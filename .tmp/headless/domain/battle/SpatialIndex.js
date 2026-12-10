"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SpatialIndex = void 0;
class SpatialIndex {
    constructor() {
        this.cells = [];
    }
    /** 每步开始重建一次（敌人会动，索引只在本步内有效）。 */
    rebuild(world) {
        this.cells.length = 0;
        const list = world.entities;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (e.kind === 'enemy' && e.alive)
                this.cells.push(e);
        }
    }
    /**
     * 圆-圆相交查询。r 是查询圆半径，目标半径取实体自己的。
     * 结果写进 out（复用数组，避免每步分配），返回 out。
     */
    queryCircle(x, y, r, out) {
        out.length = 0;
        for (let i = 0; i < this.cells.length; i++) {
            const e = this.cells[i];
            const dx = e.x - x;
            const dy = e.y - y;
            const rr = r + e.radius;
            if (dx * dx + dy * dy <= rr * rr)
                out.push(e);
        }
        return out;
    }
    /** 最近的敌人（自动攻击索敌）。maxR 内没有就返回 null。 */
    nearest(x, y, maxR) {
        let best = null;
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
    count() {
        return this.cells.length;
    }
}
exports.SpatialIndex = SpatialIndex;
