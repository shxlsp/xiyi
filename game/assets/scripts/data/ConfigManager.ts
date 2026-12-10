// 配置管理器（工作流 A3）：注册表 → 建主键索引 → 校验 → 查询。
//
// 领域层只认这个类，不关心表从哪来（web 从 resources 的 JsonAsset 读，无头模拟直接喂 JSON），
// 所以它零 cc 依赖，可在 Node 里跑。
import { ConfigError } from './ConfigError';
import { validateTables } from './schema';

export class ConfigManager {
    private tables = new Map<string, any[]>();
    private indexes = new Map<string, Map<string, any>>();
    private validated = false;

    /** 注册一张表（行数组，主键 id）。重复注册同名表会覆盖。 */
    register (name: string, rows: any[]): void {
        if (!Array.isArray(rows)) throw new ConfigError('E_TABLE_TYPE', `表 ${name} 不是数组`);
        const index = new Map<string, any>();
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (row && row.id !== undefined) index.set(String(row.id), row);
        }
        this.tables.set(name, rows);
        this.indexes.set(name, index);
        this.validated = false;
    }

    /** 校验全部表（字段 + 引用完整性）。不通过抛 ConfigError。 */
    validate (): void {
        validateTables(this.tables);
        this.validated = true;
    }

    isValidated (): boolean {
        return this.validated;
    }

    names (): string[] {
        const out: string[] = [];
        this.tables.forEach((_rows, name) => out.push(name));
        return out;
    }

    table<T> (name: string): T[] {
        const rows = this.tables.get(name);
        if (!rows) throw new ConfigError('E_TABLE_MISSING', `表未注册: ${name}`);
        return rows as T[];
    }

    /** 取一行。找不到直接抛错——配置缺失属于启动期问题，不该在战斗里静默兜底。 */
    get<T> (name: string, id: string): T {
        const row = this.find<T>(name, id);
        if (!row) throw new ConfigError('E_ROW_MISSING', `${name} 里没有 id=${id}`);
        return row;
    }

    find<T> (name: string, id: string): T | null {
        const index = this.indexes.get(name);
        if (!index) throw new ConfigError('E_TABLE_MISSING', `表未注册: ${name}`);
        const row = index.get(id);
        return row ? (row as T) : null;
    }

    has (name: string, id: string): boolean {
        const index = this.indexes.get(name);
        return !!index && index.has(id);
    }
}
