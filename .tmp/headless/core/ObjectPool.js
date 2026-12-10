"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ObjectPool = void 0;
// 对象池（工作流 A9）。
//
// 沿用 GDD 16.2 的踩坑结论：预创建、节点直挂战场层、**屏幕外隐藏代替 active=false**
// （运行时反复 active 切换会触发重建渲染数据，卡顿）。池规模做成配置项，低端机可降档。
class ObjectPool {
    /**
     * @param create  创建一个新对象（只在池空时调用）
     * @param reset   回收时复位（表现层：移到屏幕外 + 清状态）
     */
    constructor(create, reset) {
        this.create = create;
        this.reset = reset;
        this.free = [];
        this.total = 0;
    }
    /** 预创建 n 个。 */
    prewarm(n) {
        for (let i = this.total; i < n; i++) {
            this.free.push(this.create());
            this.total++;
        }
    }
    acquire() {
        const item = this.free.pop();
        if (item)
            return item;
        this.total++;
        return this.create();
    }
    release(item) {
        this.reset(item);
        this.free.push(item);
    }
    /** 当前空闲数量 / 已创建总量（调试与验收用）。 */
    stats() {
        return { free: this.free.length, total: this.total };
    }
}
exports.ObjectPool = ObjectPool;
