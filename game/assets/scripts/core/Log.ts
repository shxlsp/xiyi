// 日志。领域层与表现层共用，不依赖 cc（无头模拟时照样能打）。
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const ORDER: LogLevel[] = ['debug', 'info', 'warn', 'error'];

export class Log {
    /** 低于该级别的日志不打。发布构建可设成 'warn'。 */
    static minLevel: LogLevel = 'info';

    private static pass (level: LogLevel): boolean {
        return ORDER.indexOf(level) >= ORDER.indexOf(Log.minLevel);
    }

    static d (tag: string, ...args: any[]): void {
        if (Log.pass('debug')) console.log(`[${tag}]`, ...args);
    }

    static i (tag: string, ...args: any[]): void {
        if (Log.pass('info')) console.log(`[${tag}]`, ...args);
    }

    static w (tag: string, ...args: any[]): void {
        if (Log.pass('warn')) console.warn(`[${tag}]`, ...args);
    }

    static e (tag: string, ...args: any[]): void {
        if (Log.pass('error')) console.error(`[${tag}]`, ...args);
    }
}
