// 配置错误：带错误码，启动失败时直接把码显示给用户 / 写进日志（方案 4.1「失败处理」）。
export class ConfigError extends Error {
    readonly code: string;

    constructor (code: string, message: string) {
        super(`[${code}] ${message}`);
        this.code = code;
        this.name = 'ConfigError';
    }
}
