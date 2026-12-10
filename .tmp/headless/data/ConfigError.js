"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ConfigError = void 0;
// 配置错误：带错误码，启动失败时直接把码显示给用户 / 写进日志（方案 4.1「失败处理」）。
class ConfigError extends Error {
    constructor(code, message) {
        super(`[${code}] ${message}`);
        this.code = code;
        this.name = 'ConfigError';
    }
}
exports.ConfigError = ConfigError;
