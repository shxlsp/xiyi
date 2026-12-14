// 逻辑实体：纯数据结构（方案 4.6.1）。**不用 Cocos 节点做逻辑实体**——
// 领域层零 cc 依赖，才能无头跑模拟；表现层按 entity.id 同步池化节点。

export type EntityKind = 'player' | 'enemy' | 'bullet' | 'pickup';

export interface Entity {
    id: number;
    kind: EntityKind;
    /** 配置 id（player / enemy / bullet / drop 的行 id） */
    refId: string;
    /** 表现层资源键 'tier:id'，领域层不关心贴图 */
    skin: string;

    // 位置与运动（单位 = px，原点 = 战场中心）
    x: number;
    y: number;
    /** 上一步位置，渲染按 alpha 插值用 */
    px: number;
    py: number;
    vx: number;
    vy: number;
    radius: number;

    // 战斗属性
    hp: number;
    maxHp: number;
    atk: number;
    armor: number;
    moveSpeed: number;
    /** 有效暴击率 / 暴击倍率（角色基础 + 天赋），伤害结算直接读实体 */
    critRate: number;
    critMult: number;
    /** 不含特质加成的护甲（低血护甲每步在基础值上叠加） */
    baseArmor: number;
    /** 护盾当前值 / 上限 / 下次生成倒计时（【潮佑】） */
    shield: number;
    shieldMax: number;
    shieldTimer: number;
    /** 本局已通过【吞噬】获得的 ATK */
    killAtkGain: number;
    /** 敌人正面减伤比例（0~1），背击可绕过 */
    frontReduce: number;
    /** 敌人 AI：chase 近身 / ranged 保持距离并射击 */
    behavior: string;
    /** 敌人射程（ranged 用） */
    range: number;
    /** 敌人接触 / 射击冷却 */
    contactCooldown: number;
    /** 敌人攻击动作时长 */
    attackActionTime: number;
    /** 朝向单位向量（背击判定用） */
    facingX: number;
    facingY: number;
    /** 表现层翻面：1 右 / -1 左 */
    flip: number;

    // 生命周期
    alive: boolean;
    /** 死亡动画播完、可以从实体表里摘掉 */
    gone: boolean;
    age: number;
    /** 死亡后多久移除（<=0 表示立即） */
    removeIn: number;

    // 动作（表现层只读）
    action: string;
    baseAction: string;
    actionTime: number;
    /** 一次性动作剩余时间；<=0 时回到 baseAction */
    actionLock: number;

    // 冷却
    /** 武器冷却（玩家）/ 接触攻击冷却（敌人） */
    cooldown: number;
    /** 玩家受击后的无敌窗口剩余 */
    hurtLock: number;

    // 子弹
    /** 伤害倍率（武器倍率 × 子弹倍率） */
    mult: number;
    pierce: number;
    life: number;
    /** true = 敌方弹（打玩家） */
    hostile: boolean;
    /** 追踪转向速度（rad/s），0 = 不追踪 */
    homing: number;
    /** 命中溅射半径与倍率，0 = 不溅射 */
    splashRadius: number;
    splashMult: number;
    /** 命中击退距离（px） */
    knockback: number;
    /** 已命中过的目标 id（穿透时不重复结算） */
    hitIds: number[];

    // 拾取物
    value: number;
    /** 已被磁力吸住 */
    flying: boolean;

    // 状态（StatusSystem）：减速 / 冻结 / 眩晕 / 易伤 / 持续伤害
    slowPct: number;
    slowTime: number;
    freezeTime: number;
    stunTime: number;
    vulnPct: number;
    vulnTime: number;
    /** 持续伤害：每秒倍率（×ATK）与叠层、跳伤计时 */
    dotDps: number;
    dotTime: number;
    dotStacks: number;
    dotAcc: number;

    // 玩家局内加成（技能被动汇总，伤害 / 拾取 / 冷却 / 范围直接读实体）
    dmgPct: number;
    pickupPct: number;
    cdrPct: number;
    radiusPct: number;
    wingMax: number;

    // 子弹分裂 / 弹射（技能系统写入）
    /** 命中后分裂成几支小箭（0 = 不分裂） */
    splitCount: number;
    splitMult: number;
    splitPierce: number;
    splitCrit: boolean;
    /** 剩余弹射次数与每次衰减 */
    bounceLeft: number;
    bounceDecay: number;
    /** true = 这颗子弹不暴击（分裂小箭默认不暴击） */
    noCrit: boolean;

    // 潮孽 / 潮主（精英与 Boss 专用）
    /** minion / elite / boss */
    tier: string;
    /** 背击倍率（0 = 用 core.backMult） */
    backMult: number;
    /** 保持距离（>0 时不进身） */
    keepRange: number;
    /** 不移动 */
    stationary: boolean;
    /** 无敌剩余时间（阶段转换 / 潜渊）：期间受到的伤害为 0 */
    invulnT: number;
    /** 招式前摇 / 虚弱期间 AI 锁住不移动不攻击 */
    busyT: number;
    /** 当前阶段（0 起） */
    phase: number;
    /** 每个招式的剩余冷却（下标 = 招式序号） */
    moveCds: number[];
    /** 冲撞：剩余距离 / 速度向量 / 伤害 / 本次是否已命中 / 撞墙眩晕 */
    dashLeft: number;
    dashVx: number;
    dashVy: number;
    dashDmg: number;
    dashHit: boolean;
    dashStun: number;
    /** 共享血量组 id（0 = 不共享） */
    hpGroup: number;
    /** 同伴死亡后狂暴 */
    enraged: boolean;
    /** 已触发过几次「损失生命召唤」 */
    hpLossCount: number;
    /** 表现层缩放（分裂出的克隆体用） */
    viewScale: number;

    // 玩家诅咒（蚀羽领域：技能冷却 +x%）
    curseT: number;
    curseCdr: number;

    // 霜印（衔霜【凝霜】）：当前层数与剩余持续（秒）
    frostStacks: number;
    frostTime: number;
    /** 子弹命中时挂霜印（衔霜武器弹） */
    frostMark: boolean;
    /** 子弹命中时掉残羽概率（拾骨武器弹，0 = 不掉） */
    featherChance: number;

    // 全屏循环（蚀潮之影 P3）：剩余总时长 / 当前步（0 弹幕 1 落羽 2 冲撞）/ 下一步倒计时
    cycleT: number;
    cycleStep: number;
    cycleNext: number;
    /** 潮主召唤出的潮孽：不给击杀回血 / 治疗鱼 / 保底卡（防刷） */
    summoned: boolean;
}

export function createEntity (id: number, kind: EntityKind, refId: string, skin: string): Entity {
    return {
        id,
        kind,
        refId,
        skin,
        x: 0,
        y: 0,
        px: 0,
        py: 0,
        vx: 0,
        vy: 0,
        radius: 1,
        hp: 1,
        maxHp: 1,
        atk: 0,
        armor: 0,
        moveSpeed: 0,
        critRate: 0,
        critMult: 1,
        baseArmor: 0,
        shield: 0,
        shieldMax: 0,
        shieldTimer: 0,
        killAtkGain: 0,
        frontReduce: 0,
        behavior: 'chase',
        range: 0,
        contactCooldown: 0,
        attackActionTime: 0,
        facingX: 1,
        facingY: 0,
        flip: 1,
        alive: true,
        gone: false,
        age: 0,
        removeIn: 0,
        action: 'idle',
        baseAction: 'idle',
        actionTime: 0,
        actionLock: 0,
        cooldown: 0,
        hurtLock: 0,
        mult: 1,
        pierce: 0,
        life: 0,
        hostile: false,
        homing: 0,
        splashRadius: 0,
        splashMult: 0,
        knockback: 0,
        hitIds: [],
        value: 0,
        flying: false,
        slowPct: 0,
        slowTime: 0,
        freezeTime: 0,
        stunTime: 0,
        vulnPct: 0,
        vulnTime: 0,
        dotDps: 0,
        dotTime: 0,
        dotStacks: 0,
        dotAcc: 0,
        dmgPct: 0,
        pickupPct: 0,
        cdrPct: 0,
        radiusPct: 0,
        wingMax: 0,
        splitCount: 0,
        splitMult: 0,
        splitPierce: 0,
        splitCrit: false,
        bounceLeft: 0,
        bounceDecay: 0,
        noCrit: false,
        tier: 'minion',
        backMult: 0,
        keepRange: 0,
        stationary: false,
        invulnT: 0,
        busyT: 0,
        phase: 0,
        moveCds: [],
        dashLeft: 0,
        dashVx: 0,
        dashVy: 0,
        dashDmg: 0,
        dashHit: false,
        dashStun: 0,
        hpGroup: 0,
        enraged: false,
        hpLossCount: 0,
        viewScale: 1,
        curseT: 0,
        curseCdr: 0,
        frostStacks: 0,
        frostTime: 0,
        frostMark: false,
        featherChance: 0,
        cycleT: 0,
        cycleStep: 0,
        cycleNext: 0,
        summoned: false,
    };
}

/** 播一个一次性动作（攻击 / 受击），播完自动回 baseAction。 */
export function playAction (e: Entity, action: string, lock: number): void {
    e.action = action;
    e.actionTime = 0;
    e.actionLock = lock;
}

/** 设基础动作（待机 / 移动）。没有一次性动作在播时立即生效。 */
export function setBaseAction (e: Entity, action: string): void {
    e.baseAction = action;
    if (e.actionLock <= 0) {
        if (e.action !== action) {
            e.action = action;
            e.actionTime = 0;
        }
    }
}
