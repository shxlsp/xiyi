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
            contactDmgMult: NUM(0, 2),
            tide: { type: 'object', required: true },
            wing: { type: 'object', required: true },
            world: { type: 'object', required: true },
            heal: { type: 'object', required: true },
            audio: { type: 'object', required: true },
            feedback: { type: 'object', required: true },
            rest: { type: 'object', required: true },
            endless: { type: 'object', required: true },
            obstacles: { type: 'object', required: true },
            eliteCardMinRarity: { type: 'string', required: true, oneOf: RARITIES },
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
            wingCells: NUM(1, 5),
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
            kind: { type: 'string', required: true, oneOf: ['xp', 'heal', 'coin', 'feather'] },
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
            tideCycle: { type: 'object', required: true },
            basins: { type: 'array', required: true },
            water: SKIN,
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
    daily: {
        fields: {
            id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            desc: { type: 'string', required: true },
            metric: { type: 'string', required: true, oneOf: ['runs', 'kills', 'clears'] },
            target: NUM(1),
            reward: { type: 'object', required: true },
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
                // 潮主强制改潮位（召雾 / 掀潮）：冷却不得低于 core.tide.forceCooldown（GDD 4.5.5）
                if ((m.kind === 'tideForce' || m.kind === 'tideField') && !(m.dur > 0)) {
                    throw new ConfigError('E_MOVE_FIELD', `enemy.${r.id} 招式 ${m.id} 是改潮位招式，必须配 dur`);
                }
                if (m.kind === 'boneWall' && (!(m.n > 0) || !(m.len > 0) || !(m.width > 0) || !(m.life > 0))) {
                    throw new ConfigError('E_MOVE_FIELD', `enemy.${r.id} 招式 ${m.id} 是骨墙，必须配 n/len/width/life`);
                }
                if (m.kind === 'cycle' && (!(m.dur > 0) || !(m.interval > 0) || !Array.isArray(m.cycleDmg) || m.cycleDmg.length !== 3)) {
                    throw new ConfigError('E_MOVE_FIELD', `enemy.${r.id} 招式 ${m.id} 是全屏循环，必须配 dur/interval/cycleDmg[3]`);
                }
            }
        }
    }

    // 1.9) 业务约束：潮汐 / 翼能参数齐全且在设计边界内（GDD 4.5.5 修正幅度 ≤ ±30%）；
    //      每层低洼几何合法；改潮位招式冷却 ≥ forceCooldown
    const cores = tables.get('core');
    let forceCd = 25;
    if (cores && cores[0]) {
        const tide = cores[0].tide || {};
        const wing = cores[0].wing || {};
        const tideNums = ['warnTime', 'transitionTime', 'playerSpeedLow', 'playerSpeedHighWet',
            'enemySpeedLow', 'enemySpeedHighWet', 'enemyRegenHighWet', 'tideSkillDmgHigh',
            'tideSkillRangeLow', 'tideSkillRangeHigh', 'thunderWetBonus', 'poolRangeHigh',
            'surgeCdMultHigh', 'forceCooldown'];
        for (let i = 0; i < tideNums.length; i++) {
            if (typeof tide[tideNums[i]] !== 'number' || !Number.isFinite(tide[tideNums[i]])) {
                throw new ConfigError('E_TIDE_FIELD', `core.tide.${tideNums[i]} 缺失或非数字`);
            }
        }
        const mods = ['playerSpeedLow', 'playerSpeedHighWet', 'enemySpeedLow', 'enemySpeedHighWet',
            'tideSkillDmgHigh', 'tideSkillRangeLow', 'tideSkillRangeHigh', 'thunderWetBonus'];
        for (let i = 0; i < mods.length; i++) {
            if (Math.abs(tide[mods[i]]) > 0.3) {
                throw new ConfigError('E_TIDE_MOD', `core.tide.${mods[i]}=${tide[mods[i]]} 超出 ±30% 设计边界（GDD 4.5.5）`);
            }
        }
        forceCd = tide.forceCooldown;
        const wingNums = ['chargeNeed', 'idleRate', 'hitLock', 'cooldown', 'damageReduce',
            'knockRadius', 'knockDmgMult', 'invulnTime', 'fullSpeedPct', 'hardMax'];
        for (let i = 0; i < wingNums.length; i++) {
            if (typeof wing[wingNums[i]] !== 'number' || !Number.isFinite(wing[wingNums[i]])) {
                throw new ConfigError('E_WING_FIELD', `core.wing.${wingNums[i]} 缺失或非数字`);
            }
        }
        if (!(wing.chargeNeed > 0) || wing.idleRate < 0 || wing.idleRate > 1
            || wing.damageReduce < 0 || wing.damageReduce > 0.9 || wing.hardMax < 1 || wing.hardMax > 5) {
            throw new ConfigError('E_WING_RANGE', 'core.wing 参数越界（chargeNeed>0 / idleRate 0~1 / damageReduce 0~0.9 / hardMax 1~5）');
        }
    }
    // 1.10) 大世界 / 回血参数齐全（第二包）
    if (cores && cores[0]) {
        const wcfg = cores[0].world || {};
        const worldNums = ['tileW', 'tileH', 'tilesX', 'tilesY', 'viewHalfW', 'viewHalfH',
            'spawnMargin', 'recycleDist', 'cameraSmooth', 'cameraZoom'];
        for (let i = 0; i < worldNums.length; i++) {
            if (!(wcfg[worldNums[i]] > 0)) {
                throw new ConfigError('E_WORLD_FIELD', `core.world.${worldNums[i]} 缺失或非正数`);
            }
        }
        if (wcfg.tilesX % 2 === 0 || wcfg.tilesY % 2 === 0) {
            throw new ConfigError('E_WORLD_TILES', 'core.world.tilesX/tilesY 必须为奇数（中心块 = 原战场）');
        }
        const hcfg = cores[0].heal || {};
        const healNums = ['eliteKillPct', 'campfireCount', 'campfireRadius', 'campfireBudgetPct',
            'campfireRatePct', 'campfireHighTideMult', 'wingFullRegenPct', 'featherDropChance', 'eliteFishChance',
            'campfireCdSec'];
        for (let i = 0; i < healNums.length; i++) {
            if (typeof hcfg[healNums[i]] !== 'number' || !Number.isFinite(hcfg[healNums[i]]) || hcfg[healNums[i]] < 0) {
                throw new ConfigError('E_HEAL_FIELD', `core.heal.${healNums[i]} 缺失或非法`);
            }
        }
        // 1.11) 音效 / 打击反馈参数齐全（第三包）
        const acfg = cores[0].audio || {};
        if (typeof acfg.masterVolume !== 'number' || acfg.masterVolume < 0 || acfg.masterVolume > 1) {
            throw new ConfigError('E_AUDIO_FIELD', 'core.audio.masterVolume 必须为 0~1');
        }
        const fcfg = cores[0].feedback || {};
        const fbNums = ['flashSec', 'shakePlayerHurt', 'shakeBoss', 'hitstopSec', 'hitstopBossSec',
            'hitAnimSec', 'hitAlpha', 'hitSquash', 'hitKnockPx', 'hitEliteMult', 'hitBossMult'];
        for (let i = 0; i < fbNums.length; i++) {
            if (typeof fcfg[fbNums[i]] !== 'number' || !Number.isFinite(fcfg[fbNums[i]]) || fcfg[fbNums[i]] < 0) {
                throw new ConfigError('E_FEEDBACK_FIELD', `core.feedback.${fbNums[i]} 缺失或非法`);
            }
        }
        // 第八包：受击音效配方与技能映射齐全，层参数合法
        const recipes = acfg.hitRecipes || {};
        const recipeCats = Object.keys(recipes);
        if (!recipes.generic || recipeCats.length < 2) {
            throw new ConfigError('E_HIT_RECIPE', 'core.audio.hitRecipes 须含 generic 与分类配方');
        }
        for (let i = 0; i < recipeCats.length; i++) {
            const r = recipes[recipeCats[i]];
            if (!r || typeof r.minInterval !== 'number' || r.minInterval < 0
                || !Array.isArray(r.layers) || r.layers.length === 0) {
                throw new ConfigError('E_HIT_RECIPE', `core.audio.hitRecipes.${recipeCats[i]} 非法`);
            }
            for (let j = 0; j < r.layers.length; j++) {
                const l = r.layers[j];
                if (!l || (l.kind !== 'noise' && l.kind !== 'tone')
                    || typeof l.gain !== 'number' || l.gain <= 0 || l.gain > 1
                    || typeof l.dur !== 'number' || l.dur <= 0) {
                    throw new ConfigError('E_HIT_LAYER', `core.audio.hitRecipes.${recipeCats[i]}.layers[${j}] 非法`);
                }
            }
        }
        const hitMap = acfg.skillHitSound || {};
        const hitSources = Object.keys(hitMap);
        for (let i = 0; i < hitSources.length; i++) {
            if (!recipes[hitMap[hitSources[i]]]) {
                throw new ConfigError('E_HIT_MAP', `core.audio.skillHitSound.${hitSources[i]} 指向不存在的配方`);
            }
        }
        if (wcfg.cameraZoom < 0.5 || wcfg.cameraZoom > 3) {
            throw new ConfigError('E_WORLD_ZOOM', 'core.world.cameraZoom 必须在 0.5~3');
        }
        // 1.12) 休息三选一 / 无尽 / 障碍物参数齐全（第四包）
        const rcfg = cores[0].rest || {};
        const restNums = ['healPct', 'atkPct', 'coins'];
        for (let i = 0; i < restNums.length; i++) {
            if (typeof rcfg[restNums[i]] !== 'number' || !Number.isFinite(rcfg[restNums[i]]) || rcfg[restNums[i]] < 0) {
                throw new ConfigError('E_REST_FIELD', `core.rest.${restNums[i]} 缺失或非法`);
            }
        }
        const ecfg = cores[0].endless || {};
        const endlessNums = ['waveSec', 'hpGrowthPerWave', 'dmgGrowthPerWave', 'batchAddPerWave',
            'maxAliveAddPerWave', 'maxAliveCap', 'intervalMultPerWave', 'intervalMin',
            'eliteEveryWaves', 'bossEveryWaves'];
        for (let i = 0; i < endlessNums.length; i++) {
            if (typeof ecfg[endlessNums[i]] !== 'number' || !Number.isFinite(ecfg[endlessNums[i]]) || ecfg[endlessNums[i]] < 0) {
                throw new ConfigError('E_ENDLESS_FIELD', `core.endless.${endlessNums[i]} 缺失或非法`);
            }
        }
        if (!(ecfg.waveSec > 0) || !(ecfg.intervalMultPerWave > 0) || ecfg.eliteEveryWaves < 1 || ecfg.bossEveryWaves < 1) {
            throw new ConfigError('E_ENDLESS_RANGE', 'core.endless waveSec/intervalMultPerWave 须为正数，elite/bossEveryWaves 须 ≥1');
        }
        const ocfg = cores[0].obstacles || {};
        const obstacleNums = ['count', 'radiusWreck', 'radiusCoral', 'minCenterDist',
            'minCampfireDist', 'minGap', 'margin'];
        for (let i = 0; i < obstacleNums.length; i++) {
            if (typeof ocfg[obstacleNums[i]] !== 'number' || !Number.isFinite(ocfg[obstacleNums[i]]) || ocfg[obstacleNums[i]] < 0) {
                throw new ConfigError('E_OBSTACLE_FIELD', `core.obstacles.${obstacleNums[i]} 缺失或非法`);
            }
        }
        if (!Array.isArray(ocfg.wreckWeightByLayer) || ocfg.wreckWeightByLayer.length === 0) {
            throw new ConfigError('E_OBSTACLE_WEIGHT', 'core.obstacles.wreckWeightByLayer 必须是非空数组');
        }
        for (let i = 0; i < ocfg.wreckWeightByLayer.length; i++) {
            const wgt = ocfg.wreckWeightByLayer[i];
            if (typeof wgt !== 'number' || wgt < 0 || wgt > 1) {
                throw new ConfigError('E_OBSTACLE_WEIGHT', `core.obstacles.wreckWeightByLayer[${i}] 必须在 0~1`);
            }
        }
    }
    const runs = tables.get('run');
    if (runs) {
        for (let i = 0; i < runs.length; i++) {
            const r = runs[i];
            const cyc = r.tideCycle || {};
            if (!(cyc.low > 0) || !(cyc.mid > 0) || !(cyc.high > 0)) {
                throw new ConfigError('E_TIDE_CYCLE', `run.${r.id} 的 tideCycle 必须 low/mid/high 均为正数`);
            }
            if (!Array.isArray(r.basins) || r.basins.length === 0) {
                throw new ConfigError('E_BASINS', `run.${r.id} 缺低洼地形 basins`);
            }
            for (let k = 0; k < r.basins.length; k++) {
                const b = r.basins[k];
                if (typeof b.cx !== 'number' || typeof b.cy !== 'number'
                    || !(b.rx > 0) || !(b.ry > 0) || typeof b.rot !== 'number') {
                    throw new ConfigError('E_BASINS', `run.${r.id} basins[${k}] 几何非法（cx/cy/rot 数字、rx/ry 正数）`);
                }
            }
        }
    }
    if (enemies) {
        for (let i = 0; i < enemies.length; i++) {
            const moves = enemies[i].moves || [];
            for (let k = 0; k < moves.length; k++) {
                const m = moves[k];
                if ((m.kind === 'tideForce' || m.kind === 'tideField') && m.cd < forceCd) {
                    throw new ConfigError('E_TIDE_FORCE_CD',
                        `enemy.${enemies[i].id} 招式 ${m.id} 冷却 ${m.cd} < ${forceCd}（GDD 4.5.5 强制改潮位冷却下限）`);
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
