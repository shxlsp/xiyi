"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Log = void 0;
const ORDER = ['debug', 'info', 'warn', 'error'];
class Log {
    static pass(level) {
        return ORDER.indexOf(level) >= ORDER.indexOf(Log.minLevel);
    }
    static d(tag, ...args) {
        if (Log.pass('debug'))
            console.log(`[${tag}]`, ...args);
    }
    static i(tag, ...args) {
        if (Log.pass('info'))
            console.log(`[${tag}]`, ...args);
    }
    static w(tag, ...args) {
        if (Log.pass('warn'))
            console.warn(`[${tag}]`, ...args);
    }
    static e(tag, ...args) {
        if (Log.pass('error'))
            console.error(`[${tag}]`, ...args);
    }
}
exports.Log = Log;
/** 低于该级别的日志不打。发布构建可设成 'warn'。 */
Log.minLevel = 'info';
