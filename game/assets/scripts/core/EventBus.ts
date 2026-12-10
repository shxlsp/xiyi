// 事件总线（工作流 A8）。领域层广播事件、表现层订阅，两者不直接互相引用。
//
// 约定（方案 3.6）：高频事件（子弹命中、移动）走系统内直接调用，只有「需要外部感知」
// 的事件才广播——飘字 / 特效 / 音效 / HUD / 埋点都靠这里。
//
// 注意：不要对 Set / Map 用展开语法（3.8.8 构建压缩器会把 `[...new Set(x)]` 改写成
// `[].concat(new Set(x))`，concat 不展开 Set，运行时直接炸）。这里一律用数组。
export type Handler<T> = (payload: T) => void;

export class EventBus<EventMap extends { [K in keyof EventMap]: any }> {
    private handlers = new Map<keyof EventMap, Handler<any>[]>();

    /** 订阅。返回取消函数。 */
    on<K extends keyof EventMap> (type: K, handler: Handler<EventMap[K]>): () => void {
        let list = this.handlers.get(type);
        if (!list) {
            list = [];
            this.handlers.set(type, list);
        }
        list.push(handler);
        return () => this.off(type, handler);
    }

    off<K extends keyof EventMap> (type: K, handler: Handler<EventMap[K]>): void {
        const list = this.handlers.get(type);
        if (!list) return;
        const i = list.indexOf(handler);
        if (i >= 0) list.splice(i, 1);
    }

    /** 同步广播。订阅者里不要抛异常，异常会打断领域层当步推进。 */
    emit<K extends keyof EventMap> (type: K, payload: EventMap[K]): void {
        const list = this.handlers.get(type);
        if (!list) return;
        // 复制一份再遍历：订阅者在回调里可能取消订阅
        const copy = list.slice();
        for (let i = 0; i < copy.length; i++) copy[i](payload);
    }

    clear (): void {
        this.handlers.clear();
    }
}
