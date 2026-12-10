// 配置表 schema 与运行时校验（工作流 A3）。
//
// 为什么必须有校验：GDD 14.8 的所有结论都建立在「倍率可调」上。表写错一个字段（比如品质倍率填成 0），
// 模拟结果会静默失真，排查成本极高。所以表加载后立即校验，不通过就抛错——不允许静默用默认值。
import { ConfigError } from './ConfigError';

export type FieldType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface FieldSpec {
    type: FieldType;
    required?: boolean;
    min?: number;
    max?: number;
    /** 字符串取值枚举 */
    oneOf?: string[];
    /** 字符串格式 */
    pattern?: RegExp;
}

export interface TableSchema {
    fields: { [name: string]: FieldSpec };
    /** 引用完整性：字段路径 → 目标表。路径支持 `a.b` 与 `a[].b` */
    refs?: { path: string; table: string }[];
}

const SKIN: FieldSpec = { type: 'string', required: true, pattern: /^[a-z_]+:[a-z0-9_]+$/ };
/** 可选的资源键（有就必须是合法资源键） */
const SKIN_OPT: FieldSpec = { type: 'string', pattern: /^[a-z_]+:[a-z0-9_]+$/ };
const NUM = (min?: number, max?: number): FieldSpec => ({ type: 'number', required: true, min, max });
const CURRENCIES = ['chaobi', 'xiyu', 'chaosha', 'jinengcanye', 'chaojing', 'choujiangquan'];

const RARITIES = ['common', 'rare', 'epic', 'legend'];

export const SCHEMAS: { [table: string]: TableSchema } = {
    skill: {
        fields: {
            id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            kind: { type: 'string', required: true, oneOf: ['active', 'passive'] },
            behavior: { type: 'string', required: true },
            rarity: { type: 'string', required: true, oneOf: RARITIES },
            pool: { type: 'string', required: true, oneOf: ['initial', 'gacha'] },
            icon: SKIN,
            fx: SKIN_OPT,
            desc: { type: 'string', required: true },
            levels: { type: 'array' },
            awake: { type: 'object' },
            effect: { type: 'object' },
            maxLevel: { type: 'number', min: 1, max: 10 },
        },
        refs: [
            { path: 'awake.needs', table: 'skill' },
            { path: 'levels[].bulletId', table: 'bullet' },
        ],
    },
    core: {
        fields: {
            id: { type: 'string', required: true },
            logicHz: NUM(1, 120),
            maxStepsPerFrame: NUM(1, 20),
            armorK: NUM(1),
            minDamage: NUM(0),
            backCos: NUM(-1, 1),
            backMult: NUM(1),
            exposedMult: NUM(1),
            separationRadius: NUM(0),
            separationWeight: NUM(0, 1),
            pickupFlySpeed: NUM(0),
        },
    },
    player: {
        fields: {
            id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            title: { type: 'string', required: true },
            traitName: { type: 'string', required: true },
            traitDesc: { type: 'string', required: true },
            trait: { type: 'object' },
            role: { type: 'string', required: true },
            desc: { type: 'string', required: true },
            skin: SKIN,
            ill: SKIN,
            avatar: SKIN,
            unlock: { type: 'object', required: true },
            maxHp: NUM(1),
            atk: NUM(0),
            armor: NUM(0),
            moveSpeed: NUM(0),
            radius: NUM(1),
            critRate: NUM(0, 1),
            critMult: NUM(1),
            hurtCooldown: NUM(0),
            deathTime: NUM(0),
            pickupRange: NUM(0),
            magnetRange: NUM(0),
            weapon: { type: 'object', required: true },
        },
        refs: [{ path: 'weapon.bulletId', table: 'bullet' }],
    },
    enemy: {
        fields: {
            id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            skin: SKIN,
            tier: { type: 'string', required: true, oneOf: ['minion', 'elite', 'boss'] },
            behavior: { type: 'string', required: true, oneOf: ['chase', 'ranged'] },
            frontReduce: NUM(0, 0.9),
            range: NUM(0),
            bulletId: { type: 'string' },
            hp: NUM(1),
            atk: NUM(0),
            armor: NUM(0),
            moveSpeed: NUM(0),
            radius: NUM(1),
            contactCooldown: NUM(0),
            attackActionTime: NUM(0),
            deathTime: NUM(0),
            xp: NUM(0),
            dropId: { type: 'string', required: true },
            moves: { type: 'array' },
            backMult: { type: 'number', min: 1 },
            keepRange: { type: 'number', min: 0 },
            stationary: { type: 'boolean' },
            spawnCount: { type: 'number', min: 1, max: 8 },
            partnerEnrage: { type: 'object' },
            hpLossSummon: { type: 'object' },
        },
        refs: [
            { path: 'dropId', table: 'drop' },
            { path: 'bulletId', table: 'bullet' },
            { path: 'moves[].enemy', table: 'enemy' },
            { path: 'moves[].bulletId', table: 'bullet' },
            { path: 'hpLossSummon.enemy', table: 'enemy' },
        ],
    },
    bullet: {
        fields: {
            id: { type: 'string', required: true },
            skin: SKIN,
            speed: NUM(0),
            radius: NUM(1),
            life: NUM(0),
            pierce: NUM(0),
            damageMult: NUM(0),
            hostile: { type: 'boolean', required: true },
        },
    },
    drop: {
        fields: {
            id: { type: 'string', required: true },
            kind: { type: 'string', required: true, oneOf: ['xp', 'heal', 'coin'] },
            skin: SKIN,
            radius: NUM(1),
            scale: NUM(0),
            value: { type: 'number', min: 0 },
        },
    },
    level: {
        fields: {
            id: { type: 'string', required: true },
            level: NUM(1),
            xpNeed: NUM(1),
            atkAdd: NUM(0),
            maxHpAdd: NUM(0),
            healPct: NUM(0, 1),
            healFlat: NUM(0),
        },
    },
    run: {
        fields: {
            id: { type: 'string', required: true },
            index: NUM(1, 99),
            name: { type: 'string', required: true },
            desc: { type: 'string', required: true },
            bg: SKIN,
            duration: NUM(1),
            arena: { type: 'object', required: true },
            spawn: { type: 'object', required: true },
            enemies: { type: 'array', required: true },
            hpMult: NUM(0.01),
            dmgMult: NUM(0.01),
            speedMult: NUM(0.01),
            xpMult: NUM(0.01),
            startLevel: NUM(1),
            reward: { type: 'object', required: true },
            unlock: { type: 'object', required: true },
            elites: { type: 'array' },
            boss: { type: 'string' },
        },
        refs: [
            { path: 'enemies[].id', table: 'enemy' },
            { path: 'elites[].id', table: 'enemy' },
            { path: 'boss', table: 'enemy' },
        ],
    },
    talent: {
        fields: {
            id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            desc: { type: 'string', required: true },
            maxLevel: NUM(1, 20),
            costs: { type: 'array', required: true },
            effect: { type: 'object', required: true },
        },
    },
    achievement: {
        fields: {
            id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            desc: { type: 'string', required: true },
            cond: { type: 'object', required: true },
            rewardCrystal: NUM(0),
        },
    },
    shop: {
        fields: {
            id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            from: { type: 'string', required: true, oneOf: CURRENCIES },
            fromAmount: NUM(1),
            to: { type: 'string', required: true, oneOf: CURRENCIES },
            toAmount: NUM(1),
            dailyCap: NUM(1),
        },
    },
};

function typeOf (v: any): FieldType | 'null' {
    if (v === null || v === undefined) return 'null';
    if (Array.isArray(v)) return 'array';
    const t = typeof v;
    if (t === 'string' || t === 'number' || t === 'boolean' || t === 'object') return t as FieldType;
    return 'null';
}

function checkField (table: string, rowId: string, name: string, spec: FieldSpec, value: any): void {
    const t = typeOf(value);
    if (t === 'null') {
        if (spec.required) throw new ConfigError('E_FIELD_MISSING', `${table}.${rowId}.${name} 缺失`);
        return;
    }
    if (t !== spec.type) {
        throw new ConfigError('E_FIELD_TYPE', `${table}.${rowId}.${name} 类型应为 ${spec.type}，实际 ${t}`);
    }
    if (spec.type === 'number') {
        if (!Number.isFinite(value)) throw new ConfigError('E_FIELD_NAN', `${table}.${rowId}.${name} 不是有限数`);
        if (spec.min !== undefined && value < spec.min) {
            throw new ConfigError('E_FIELD_RANGE', `${table}.${rowId}.${name}=${value} 小于下限 ${spec.min}`);
        }
        if (spec.max !== undefined && value > spec.max) {
            throw new ConfigError('E_FIELD_RANGE', `${table}.${rowId}.${name}=${value} 大于上限 ${spec.max}`);
        }
    }
    if (spec.type === 'string') {
        if (spec.oneOf && spec.oneOf.indexOf(value) < 0) {
            throw new ConfigError('E_FIELD_ENUM', `${table}.${rowId}.${name}=${value} 不在 [${spec.oneOf.join(',')}]`);
        }
        if (spec.pattern && !spec.pattern.test(value)) {
            throw new ConfigError('E_FIELD_FORMAT', `${table}.${rowId}.${name}=${value} 格式不符 ${spec.pattern}`);
        }
    }
}

/** 按路径取出所有值。`a[].b` 会对数组逐项下钻。 */
function collect (row: any, path: string, out: any[]): void {
    const parts = path.split('.');
    let cur: any[] = [row];
    for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        const next: any[] = [];
        if (seg.endsWith('[]')) {
            const key = seg.slice(0, -2);
            for (let j = 0; j < cur.length; j++) {
                const arr = cur[j] ? cur[j][key] : null;
                if (Array.isArray(arr)) for (let k = 0; k < arr.length; k++) next.push(arr[k]);
            }
        } else {
            for (let j = 0; j < cur.length; j++) {
                const v = cur[j] ? cur[j][seg] : undefined;
                if (v !== undefined && v !== null) next.push(v);
            }
        }
        cur = next;
    }
    for (let i = 0; i < cur.length; i++) out.push(cur[i]);
}

/**
 * 校验一批表。tables: 表名 → 行数组。
 * 失败抛 ConfigError（带错误码），调用方负责「启动即报错并显示错误码」。
 */
export function validateTables (tables: Map<string, any[]>): void {
    const ids = new Map<string, Set<string>>();
    const names: string[] = [];
    tables.forEach((_rows, name) => names.push(name));

    // 1) 字段级校验 + 主键唯一
    for (let n = 0; n < names.length; n++) {
        const name = names[n];
        const schema = SCHEMAS[name];
        if (!schema) throw new ConfigError('E_TABLE_UNKNOWN', `没有 schema 的表: ${name}`);
        const rows = tables.get(name) as any[];
        if (!Array.isArray(rows) || rows.length === 0) {
            throw new ConfigError('E_TABLE_EMPTY', `表 ${name} 为空`);
        }
        const set = new Set<string>();
        for (let r = 0; r < rows.length; r++) {
            const row = rows[r];
            const rowId = row && row.id !== undefined ? String(row.id) : `#${r}`;
            if (row.id === undefined || row.id === null || row.id === '') {
                throw new ConfigError('E_PK_MISSING', `${name} 第 ${r} 行没有主键 id`);
            }
            if (set.has(rowId)) throw new ConfigError('E_PK_DUP', `${name} 主键重复: ${rowId}`);
            set.add(rowId);
            const fields = schema.fields;
            for (const fname in fields) checkField(name, rowId, fname, fields[fname], row[fname]);
            // 表里出现 schema 没声明的字段：提示但不拦（避免加字段时必须同步改 schema 才能跑）
        }
        ids.set(name, set);
    }

    // 1.5) 业务约束：projectile 武器必须有 bulletId
    const players = tables.get('player');
    if (players) {
        for (let i = 0; i < players.length; i++) {
            const w = players[i].weapon;
            if (w && w.kind === 'projectile' && !w.bulletId) {
                throw new ConfigError('E_WEAPON_BULLET', `player.${players[i].id} 的 projectile 武器缺 bulletId`);
            }
        }
    }

    // 1.6) 业务约束：天赋每级花费数组长度必须等于最大等级
    const talents = tables.get('talent');
    if (talents) {
        for (let i = 0; i < talents.length; i++) {
            const t = talents[i];
            if (!Array.isArray(t.costs) || t.costs.length !== t.maxLevel) {
                throw new ConfigError('E_TALENT_COSTS',
                    `talent.${t.id} 的 costs 长度 ${Array.isArray(t.costs) ? t.costs.length : '非数组'} ≠ maxLevel ${t.maxLevel}`);
            }
        }
    }

    // 1.7) 业务约束：主动技能必须有 5 级参数；被动必须有 effect 与 maxLevel；
    //      觉醒搭档必须是被动技能
    const skills = tables.get('skill');
    if (skills) {
        for (let i = 0; i < skills.length; i++) {
            const k = skills[i];
            if (k.kind === 'active') {
                if (!Array.isArray(k.levels) || k.levels.length !== 5) {
                    throw new ConfigError('E_SKILL_LEVELS', `skill.${k.id} 主动技能必须有 5 级参数（实际 ${Array.isArray(k.levels) ? k.levels.length : '非数组'}）`);
                }
                if (k.awake && !k.awake.params) {
                    throw new ConfigError('E_SKILL_AWAKE', `skill.${k.id} 的觉醒缺 params`);
                }
            } else {
                if (!k.effect || typeof k.effect !== 'object') {
                    throw new ConfigError('E_SKILL_EFFECT', `skill.${k.id} 被动技能缺 effect`);
                }
                if (!k.maxLevel) throw new ConfigError('E_SKILL_MAX', `skill.${k.id} 被动技能缺 maxLevel`);
            }
        }
        for (let i = 0; i < skills.length; i++) {
            const k = skills[i];
            if (!k.awake || !k.awake.needs) continue;
            const need = skills.find((x: any) => x.id === k.awake.needs);
            if (!need || need.kind !== 'passive') {
                throw new ConfigError('E_SKILL_AWAKE_NEEDS', `skill.${k.id} 的觉醒搭档 ${k.awake.needs} 必须是已存在的被动技能`);
            }
        }
    }

    // 1.8) 业务约束：潮孽 / 潮主必须配招式，小兵不能配；招式字段自洽
    const enemies = tables.get('enemy');
    if (enemies) {
        for (let i = 0; i < enemies.length; i++) {
            const r = enemies[i];
            // 潮孽 / 潮主要么有招式，要么有被动机制（双生 / 不移动 / 多只同刷）
            const mechanic = !!(r.partnerEnrage || r.spawnCount || r.stationary);
            if (r.tier !== 'minion' && !mechanic && (!Array.isArray(r.moves) || r.moves.length === 0)) {
                throw new ConfigError('E_ELITE_NO_MOVES', `enemy.${r.id} 是 ${r.tier}，必须配 moves 或被动机制`);
            }
            if (r.tier === 'minion' && r.moves) {
                throw new ConfigError('E_MINION_MOVES', `enemy.${r.id} 是小兵，不能配 moves`);
            }
            const moves = r.moves || [];
            for (let k = 0; k < moves.length; k++) {
                const m = moves[k];
                if (typeof m.phase !== 'number' || typeof m.cd !== 'number') {
                    throw new ConfigError('E_MOVE_FIELD', `enemy.${r.id} 招式 ${m.id} 缺 phase / cd`);
                }
                if (m.kind === 'volley' && !m.bulletId) {
                    throw new ConfigError('E_MOVE_FIELD', `enemy.${r.id} 招式 ${m.id} 是弹幕，必须配 bulletId`);
                }
                if (m.kind === 'summon' && !m.enemy) {
                    throw new ConfigError('E_MOVE_FIELD', `enemy.${r.id} 招式 ${m.id} 是召唤，必须配 enemy`);
                }
            }
        }
    }

    // 2) 引用完整性
    for (let n = 0; n < names.length; n++) {
        const name = names[n];
        const schema = SCHEMAS[name];
        if (!schema.refs) continue;
        const rows = tables.get(name) as any[];
        for (let r = 0; r < rows.length; r++) {
            for (let k = 0; k < schema.refs.length; k++) {
                const ref = schema.refs[k];
                const target = ids.get(ref.table);
                if (!target) throw new ConfigError('E_REF_TABLE', `${name} 引用了不存在的表 ${ref.table}`);
                const values: any[] = [];
                collect(rows[r], ref.path, values);
                for (let v = 0; v < values.length; v++) {
                    if (!target.has(String(values[v]))) {
                        throw new ConfigError('E_REF_MISSING',
                            `${name}.${rows[r].id} 的 ${ref.path}=${values[v]} 在 ${ref.table} 里不存在`);
                    }
                }
            }
        }
    }
}
