// 时间服务（工作流 A6）。
//
// 硬约束 R6：跨天重置、每日免费抽奖、广告次数、活动起止判定一律走这里，禁止业务代码裸用
// Date.now()（玩家改系统时间即可刷奖励）。战斗内的时间推进用 World.time，不走这里。
export class TimeService {
    /** 服务器时间 - 本地时间（毫秒），登录时校准一次 */
    private offset = 0;

    setOffset (ms: number): void {
        this.offset = ms;
    }

    now (): number {
        return Date.now() + this.offset;
    }

    /** 'YYYYMMDD'，按本地时区（服务器时区偏移并入 offset 后同理） */
    today (): string {
        const d = new Date(this.now());
        const m = d.getMonth() + 1;
        const day = d.getDate();
        return `${d.getFullYear()}${m < 10 ? '0' : ''}${m}${day < 10 ? '0' : ''}${day}`;
    }

    isSameDay (a: string, b: string): boolean {
        return a === b;
    }
}

export const timeService = new TimeService();
