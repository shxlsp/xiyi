"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EventBus = void 0;
class EventBus {
    constructor() {
        this.handlers = new Map();
    }
    /** 订阅。返回取消函数。 */
    on(type, handler) {
        let list = this.handlers.get(type);
        if (!list) {
            list = [];
            this.handlers.set(type, list);
        }
        list.push(handler);
        return () => this.off(type, handler);
    }
    off(type, handler) {
        const list = this.handlers.get(type);
        if (!list)
            return;
        const i = list.indexOf(handler);
        if (i >= 0)
            list.splice(i, 1);
    }
    /** 同步广播。订阅者里不要抛异常，异常会打断领域层当步推进。 */
    emit(type, payload) {
        const list = this.handlers.get(type);
        if (!list)
            return;
        // 复制一份再遍历：订阅者在回调里可能取消订阅
        const copy = list.slice();
        for (let i = 0; i < copy.length; i++)
            copy[i](payload);
    }
    clear() {
        this.handlers.clear();
    }
}
exports.EventBus = EventBus;
