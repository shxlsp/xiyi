// 随机服务（工作流 A7）——战斗内所有随机走 seeded RNG，同种子同输入 → 同结果。
//
// 硬约束 R3：领域层禁止 Math.random()。抽奖用安全随机（平台层），不在这里。
// 算法 mulberry32：32 位状态，周期 2^32，实现只有几行，够战斗与模拟用。
export class Random {
    private s: number;

    constructor (seed: number) {
        this.s = seed | 0;
    }

    /** [0, 1) */
    next (): number {
        this.s = (this.s + 0x6D2B79F5) | 0;
        let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    /** [a, b) */
    range (a: number, b: number): number {
        return a + (b - a) * this.next();
    }

    /** [a, b] 整数 */
    int (a: number, b: number): number {
        return a + Math.floor(this.next() * (b - a + 1));
    }

    chance (p: number): boolean {
        return this.next() < p;
    }

    pick<T> (list: T[]): T {
        return list[Math.floor(this.next() * list.length)];
    }

    /** 按权重抽一个。权重全为 0 时返回第一项（不静默抛错，配置校验会先拦住权重和为 0 的表）。 */
    weighted<T extends { weight: number }> (list: T[]): T {
        let sum = 0;
        for (let i = 0; i < list.length; i++) sum += list[i].weight;
        if (sum <= 0) return list[0];
        let roll = this.next() * sum;
        for (let i = 0; i < list.length; i++) {
            roll -= list[i].weight;
            if (roll < 0) return list[i];
        }
        return list[list.length - 1];
    }
}
