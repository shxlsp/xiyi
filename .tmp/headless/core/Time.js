"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.timeService = exports.TimeService = void 0;
// 时间服务（工作流 A6）。
//
// 硬约束 R6：跨天重置、每日免费抽奖、广告次数、活动起止判定一律走这里，禁止业务代码裸用
// Date.now()（玩家改系统时间即可刷奖励）。战斗内的时间推进用 World.time，不走这里。
class TimeService {
    constructor() {
        /** 服务器时间 - 本地时间（毫秒），登录时校准一次 */
        this.offset = 0;
    }
    setOffset(ms) {
        this.offset = ms;
    }
    now() {
        return Date.now() + this.offset;
    }
    /** 'YYYYMMDD'，按本地时区（服务器时区偏移并入 offset 后同理） */
    today() {
        const d = new Date(this.now());
        const m = d.getMonth() + 1;
        const day = d.getDate();
        return `${d.getFullYear()}${m < 10 ? '0' : ''}${m}${day < 10 ? '0' : ''}${day}`;
    }
    isSameDay(a, b) {
        return a === b;
    }
}
exports.TimeService = TimeService;
exports.timeService = new TimeService();
