// 配置表行类型（工作流 A3）。纯类型，不依赖 cc，领域层 / 表现层共用。
//
// 硬约束 R2：数值倍率一律来自这些表，领域层代码里不写死 gameplay 数字。
// 表文件在 assets/resources/data/*.json，字段与这里一一对应（schema.ts 负责运行时校验）。

export interface CoreRow {
    id: string;
    /** 逻辑步长频率（Hz），与渲染帧率解耦 */
    logicHz: number;
    /** 单帧最多补几步逻辑（防卡顿后一次补太多） */
    maxStepsPerFrame: number;
    /** 减伤公式常数：减伤 = armor / (armor + armorK) */
    armorK: number;
    /** 单次伤害下限（防止高减伤目标完全免疫） */
    minDamage: number;
    /** 背击判定：子弹方向 · 目标朝向 > backCos 视为打在背后 */
    backCos: number;
    backMult: number;
    exposedMult: number;
    /** 敌人互相推开的距离与权重 */
    separationRadius: number;
    separationWeight: number;
    /** 拾取物被磁力吸住后的飞行速度（px/s） */
    pickupFlySpeed: number;
}

export type CurrencyId = 'chaobi' | 'xiyu' | 'chaosha' | 'jinengcanye' | 'chaojing' | 'choujiangquan';

export interface UnlockCond {
    /** default=初始可用；clear=通关某层；achievement=成就；paid=潮晶购买 */
    type: 'default' | 'clear' | 'achievement' | 'paid';
    /** type=clear：需要通关的层序号 */
    layer?: number;
    /** type=achievement：成就 id */
    achievement?: string;
    /** type=achievement：累计击杀门槛（可选） */
    kills?: number;
    /** type=paid：币种与价格 */
    currency?: CurrencyId;
    price?: number;
}

export interface WeaponRow {
    /** projectile=发射子弹；melee=近战（不产生子弹实体） */
    kind: 'projectile' | 'melee';
    /** kind=projectile 必填 */
    bulletId?: string;
    cooldown: number;
    range: number;
    damageMult: number;
    count: number;
    spreadDeg: number;
    /** 开火时播放攻击动作的时长（秒），表现层据此回到待机动作 */
    attackActionTime: number;
    /** 追踪转向速度（rad/s），0 = 不追踪 */
    homing: number;
    /** 命中溅射半径（px）与倍率，0 = 不溅射 */
    splashRadius: number;
    splashMult: number;
    /** 近战扇形角度（度），0 = 只打最近一个 */
    meleeArcDeg: number;
    /** 命中击退距离（px） */
    knockback: number;
}

/** 角色专属特质（GDD 5.4）。只放已经接入领域层的效果；没接入的特质只有名字与描述。 */
export interface TraitEffects {
    /** 【老练】生命比例低于 below 时护甲 + add */
    lowHpArmor?: { below: number; add: number };
    /** 【吞噬】每次击杀 + per ATK，本局上限 max */
    killAtk?: { per: number; max: number };
    /** 【见习】每 every 级全属性 + pct（ATK / 最大 HP / 移速） */
    levelBonus?: { every: number; pct: number };
    /** 【潮佑】每 interval 秒生成吸收 maxHp×pct 的护盾 */
    shield?: { interval: number; pct: number };
}

export interface PlayerRow {
    id: string;
    name: string;
    title: string;
    /** 专属特质名（GDD 5.4），界面展示用 */
    traitName: string;
    traitDesc: string;
    /** 已接入领域层的特质效果；未接入的特质不填 */
    trait?: TraitEffects;
    /** 定位短标签，如「均衡远程」 */
    role: string;
    desc: string;
    /** 立绘与头像资源键 */
    ill: string;
    avatar: string;
    unlock: UnlockCond;
    /** 表现层资源键 'tier:id'，领域层不关心贴图 */
    skin: string;
    maxHp: number;
    atk: number;
    armor: number;
    moveSpeed: number;
    radius: number;
    critRate: number;
    critMult: number;
    /** 受击后的无敌窗口（秒），防止被围住瞬间蒸发 */
    hurtCooldown: number;
    /** 死亡动画时长（秒） */
    deathTime: number;
    pickupRange: number;
    magnetRange: number;
    weapon: WeaponRow;
}

export interface EnemyRow {
    id: string;
    name: string;
    skin: string;
    tier: 'minion' | 'elite' | 'boss';
    /** chase=近身追打；ranged=保持距离并射击 */
    behavior: 'chase' | 'ranged';
    /** 正面减伤比例（0~1），背击可绕过 */
    frontReduce: number;
    /** ranged 的射程（px）；chase 填 0 */
    range: number;
    /** ranged 使用的子弹行 id（chase 不填） */
    bulletId?: string;
    hp: number;
    atk: number;
    armor: number;
    moveSpeed: number;
    radius: number;
    contactCooldown: number;
    /** 接触攻击时播放攻击动作的时长（秒） */
    attackActionTime: number;
    /** 死亡动画时长（秒），播完才移除 */
    deathTime: number;
    xp: number;
    dropId: string;
    /** 潮孽 / 潮主的招式表（小兵不填） */
    moves?: EnemyMove[];
    /** 背击倍率（不填用 core.backMult） */
    backMult?: number;
    /** 保持距离（px）：大于 0 时不进身，只靠招式打 */
    keepRange?: number;
    /** 不移动（潮茧母体） */
    stationary?: boolean;
    /** 一次刷几只（双生潮灵 = 2） */
    spawnCount?: number;
    /** 同伴死亡后狂暴（双生潮灵） */
    partnerEnrage?: { atkSpeedPct: number; speedPct: number };
    /** 每损失 everyPct 生命召唤一波（蚀潮之影「唤潮」） */
    hpLossSummon?: { everyPct: number; enemy: string; n: number };
}

/** 潮孽 / 潮主招式。dmg 为绝对伤害（不乘层系数）。 */
export interface EnemyMove {
    id: string;
    /** circle 自身红圈 / circleAt 指定位置红圈 / arc 扇形 / dash 冲撞长条 / line 直线贯穿
     *  volley 弹幕 / summon 召唤小兵 / summonElite 召唤潮孽 / zone 毒雾区 / safeZone 圈外受伤
     *  split 分裂（共享血量）/ blink 瞬移突袭 / submerge 潜渊 / pull 漩涡 / curse 诅咒 / rest 虚弱 */
    kind: 'circle' | 'circleAt' | 'arc' | 'dash' | 'line' | 'volley' | 'summon' | 'summonElite'
        | 'zone' | 'safeZone' | 'split' | 'blink' | 'submerge' | 'pull' | 'curse' | 'rest';
    /** 需要的最低阶段（0 起；Boss 按 66% / 33% 切阶段） */
    phase: number;
    /** 冷却（秒） */
    cd: number;
    /** 预警时长（秒） */
    warn?: number;
    /** 伤害（绝对值） */
    dmg?: number;
    /** 连发次数与间隔（震地三连 / 钳击二连 / 连冲） */
    count?: number;
    interval?: number;
    /** 半径（circle / arc / zone / safeZone / blink / pull / circleAt） */
    radius?: number;
    /** 扇形半角（弧度，arc） */
    arc?: number;
    /** 长条长度与宽度（dash / line） */
    len?: number;
    width?: number;
    /** 冲撞速度（dash）与撞墙眩晕（秒） */
    speed?: number;
    stunOnWall?: number;
    /** circleAt 的落点：player 玩家脚下 / random 玩家周围随机 */
    at?: 'player' | 'random';
    spread?: number;
    /** 弹幕：发数 / 夹角（弧度）/ 弹速 / 悬停（秒）/ 阵型 */
    bullets?: number;
    spreadAngle?: number;
    bulletId?: string;
    bulletSpeed?: number;
    hover?: number;
    pattern?: 'ring' | 'fan' | 'aimed';
    /** 召唤：敌人 id 与数量 */
    enemy?: string;
    n?: number;
    /** 区域：持续（秒）与每秒伤害 */
    life?: number;
    dps?: number;
    /** 分裂：克隆数量 */
    clones?: number;
    /** 漩涡：牵引速度（px/s）与持续 */
    force?: number;
    /** 持续时间（submerge / pull / curse / rest） */
    dur?: number;
    /** 诅咒：玩家技能冷却 +cdrPct */
    cdrPct?: number;
}

export interface BulletRow {
    id: string;
    skin: string;
    speed: number;
    radius: number;
    life: number;
    pierce: number;
    damageMult: number;
    /** true = 敌方弹（打玩家），false = 玩家弹（打敌人） */
    hostile: boolean;
}

export interface DropRow {
    id: string;
    /** xp 经验 / heal 治疗鱼（回复 maxHp × value）/ coin 局内潮币（+value） */
    kind: 'xp' | 'heal' | 'coin';
    skin: string;
    radius: number;
    scale: number;
    /** heal：回复比例；coin：潮币数 */
    value?: number;
}

export interface LevelRow {
    id: string;
    level: number;
    /** 从该级升到下一级所需经验 */
    xpNeed: number;
    atkAdd: number;
    maxHpAdd: number;
    /** 升级时按最大生命比例回复 */
    healPct: number;
    /** 升级时固定回复量 */
    healFlat: number;
}

export interface RunSpawnRow {
    interval: number;
    batch: number;
    maxAlive: number;
    ringMin: number;
    ringMax: number;
    minPlayerDist: number;
}

export interface RunRow {
    id: string;
    /** 层序号 1..5 */
    index: number;
    name: string;
    desc: string;
    /** 底图资源键 'tier:id' */
    bg: string;
    /** 一局时长（秒），撑到即胜利 */
    duration: number;
    /** 战场尺寸（px），原点在战场中心 */
    arena: { w: number; h: number };
    spawn: RunSpawnRow;
    enemies: { id: string; weight: number }[];
    /** GDD 7.1 层系数：生命 / 伤害 / 移速 / 经验 */
    hpMult: number;
    dmgMult: number;
    speedMult: number;
    xpMult: number;
    /** 起始等级补偿（技能系统接入前的过渡：按 GDD 14.1 该层预期等级起步） */
    startLevel: number;
    /** 结算奖励：通关潮币 / 通关汐羽 / 每次击杀潮币 */
    reward: { clearCoins: number; clearXiyu: number; killCoins: number };
    unlock: UnlockCond;
    /** 潮孽时刻表：到点刷一只（at 秒） */
    elites?: { at: number; id: string }[];
    /** 层末潮主（敌人表行 id）；填了就不再「撑到即胜利」，改为击杀潮主才通关 */
    boss?: string;
}

export interface TalentEffect {
    atkAdd?: number;
    maxHpAdd?: number;
    moveSpeedPct?: number;
    critRateAdd?: number;
    armorAdd?: number;
    coinPct?: number;
    xpPct?: number;
    wingMaxAdd?: number;
    skillSlotAdd?: number;
    reviveAdd?: number;
}

export interface TalentRow {
    id: string;
    name: string;
    desc: string;
    maxLevel: number;
    /** 每级花费（潮币），长度 = maxLevel */
    costs: number[];
    /** 额外消耗汐羽（仅满级后一次性） */
    costXiyu?: number;
    effect: TalentEffect;
}

export interface ShopRow {
    id: string;
    name: string;
    from: CurrencyId;
    fromAmount: number;
    to: CurrencyId;
    toAmount: number;
    /** 每日可获得的上限（按 to 币种计） */
    dailyCap: number;
}

export interface AchievementRow {
    id: string;
    name: string;
    desc: string;
    /** 达成条件；endlessWaves 在无尽模式接入前不会达成 */
    cond: { type: 'clear'; layer: number } | { type: 'endlessWaves'; waves: number };
    /** 首次达成奖励的潮晶 */
    rewardCrystal: number;
}

export type SkillRarity = 'common' | 'rare' | 'epic' | 'legend';

/** 主动技能的参数（每级一份完整参数；觉醒只覆盖 awake.params 里给出的字段） */
export interface SkillParams {
    /** 冷却（秒） */
    cd?: number;
    /** 伤害倍率（×ATK） */
    dmg?: number;
    /** 数量（环 / 子弹 / 道数 / 召唤物 / 冲刺次数 / 复制次数） */
    count?: number;
    /** 半径 / 范围（px） */
    radius?: number;
    /** 环绕角速度（度/秒） */
    degPerSec?: number;
    /** 同一敌人再次命中的冷却（秒） */
    hitCd?: number;
    /** 减速比例 / 持续 */
    slowPct?: number;
    slowTime?: number;
    /** 流血：概率 / 每秒倍率 / 持续 */
    bleedChance?: number;
    bleedDps?: number;
    bleedTime?: number;
    /** 蚀：每秒倍率 / 持续 / 叠层上限 */
    erosionDps?: number;
    erosionTime?: number;
    erosionMax?: number;
    /** 分裂：数量 / 倍率 / 穿透 / 可暴击 */
    splitCount?: number;
    splitMult?: number;
    splitPierce?: number;
    splitCrit?: boolean;
    /** 弹射：次数 / 每次衰减 */
    bounces?: number;
    decay?: number;
    /** 光束：长度 / 宽度 / 道数 / 散射角 */
    length?: number;
    width?: number;
    beams?: number;
    spreadDeg?: number;
    /** 区域：触发概率 / 持续 / 每秒倍率 / 扩散时间 / 扩散倍率 */
    chance?: number;
    duration?: number;
    dps?: number;
    expandAt?: number;
    expandMult?: number;
    /** 是否跟随玩家 */
    follow?: boolean;
    /** 坠羽：预警时间 / 眩晕 */
    delay?: number;
    stun?: number;
    /** 涡渊：牵引时间 / 牵引力 / 引力场时间 / 引力场每秒倍率 */
    pullTime?: number;
    pull?: number;
    fieldTime?: number;
    fieldDps?: number;
    /** 潮雷：分裂道数 / 分裂倍率 */
    split?: number;
    /** 凝潮：冻结时长 / 易伤 */
    freeze?: number;
    vulnPct?: number;
    /** 召唤：攻击间隔 / 可暴击 / 冲刺后存在时长 */
    interval?: number;
    crit?: boolean;
    persist?: number;
    /** 潮涌：击退距离 / 二次回卷 / 回卷伤害 */
    knock?: number;
    second?: boolean;
    secondDmg?: number;
    /** 冲刺：距离 */
    distance?: number;
    /** 回声：威力倍率 */
    power?: number;
    /** 复制次数（回声 / 冲刺） */
    times?: number;
    /** 子弹行 id（shoot / bounce 用） */
    bulletId?: string;
}

/** 被动技能每层效果 */
export interface PassiveEffect {
    dmgPct?: number;
    maxHpAdd?: number;
    healFlat?: number;
    pickupPct?: number;
    moveSpeedPct?: number;
    critRateAdd?: number;
    critMultAdd?: number;
    cdrPct?: number;
    radiusPct?: number;
    wingMaxAdd?: number;
    wingChargePct?: number;
    coinPct?: number;
}

export interface SkillAwake {
    /** 觉醒形态名 */
    name: string;
    /** 需要的被动技能 id */
    needs: string;
    icon: string;
    desc: string;
    /** 覆盖到当前等级参数上的质变参数 */
    params: SkillParams;
}

export interface SkillRow {
    id: string;
    name: string;
    kind: 'active' | 'passive';
    /**
     * 主动：orbit 环绕 / shoot 分裂弹 / bounce 弹射弹 / beam 光束 /
     *       zoneKill 击杀留云 / zoneFeet 脚下区域 / zoneFall 天降 / vortex 漩涡 /
     *       strike 雷击 / freeze 冻结 / summonFollow 跟随召唤 / summonDash 冲刺召唤 /
     *       tide 全屏潮涌 / dash 冲刺 / echo 复制
     * 被动：stat
     */
    behavior: string;
    rarity: SkillRarity;
    /** initial = 开局即拥有；gacha = 只能通过「羽匣」抽奖获得 */
    pool: 'initial' | 'gacha';
    /** 卡片图标与技能特效资源键 */
    icon: string;
    fx?: string;
    desc: string;
    /** 主动技能 Lv1–Lv5 的完整参数 */
    levels?: SkillParams[];
    /** 觉醒（Lv5 + 对应被动 ≥1 层） */
    awake?: SkillAwake;
    /** 被动技能每层效果与层数上限 */
    effect?: PassiveEffect;
    maxLevel?: number;
}
