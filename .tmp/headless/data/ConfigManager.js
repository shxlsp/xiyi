"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ConfigManager = void 0;
// 配置管理器（工作流 A3）：注册表 → 建主键索引 → 校验 → 查询。
//
// 领域层只认这个类，不关心表从哪来（web 从 resources 的 JsonAsset 读，无头模拟直接喂 JSON），
// 所以它零 cc 依赖，可在 Node 里跑。
const ConfigError_1 = require("./ConfigError");
const schema_1 = require("./schema");
class ConfigManager {
    constructor() {
        this.tables = new Map();
        this.indexes = new Map();
        this.validated = false;
    }
    /** 注册一张表（行数组，主键 id）。重复注册同名表会覆盖。 */
    register(name, rows) {
        if (!Array.isArray(rows))
            throw new ConfigError_1.ConfigError('E_TABLE_TYPE', `表 ${name} 不是数组`);
        const index = new Map();
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (row && row.id !== undefined)
                index.set(String(row.id), row);
        }
        this.tables.set(name, rows);
        this.indexes.set(name, index);
        this.validated = false;
    }
    /** 校验全部表（字段 + 引用完整性）。不通过抛 ConfigError。 */
    validate() {
        (0, schema_1.validateTables)(this.tables);
        this.validated = true;
    }
    isValidated() {
        return this.validated;
    }
    names() {
        const out = [];
        this.tables.forEach((_rows, name) => out.push(name));
        return out;
    }
    table(name) {
        const rows = this.tables.get(name);
        if (!rows)
            throw new ConfigError_1.ConfigError('E_TABLE_MISSING', `表未注册: ${name}`);
        return rows;
    }
    /** 取一行。找不到直接抛错——配置缺失属于启动期问题，不该在战斗里静默兜底。 */
    get(name, id) {
        const row = this.find(name, id);
        if (!row)
            throw new ConfigError_1.ConfigError('E_ROW_MISSING', `${name} 里没有 id=${id}`);
        return row;
    }
    find(name, id) {
        const index = this.indexes.get(name);
        if (!index)
            throw new ConfigError_1.ConfigError('E_TABLE_MISSING', `表未注册: ${name}`);
        const row = index.get(id);
        return row ? row : null;
    }
    has(name, id) {
        const index = this.indexes.get(name);
        return !!index && index.has(id);
    }
}
exports.ConfigManager = ConfigManager;
