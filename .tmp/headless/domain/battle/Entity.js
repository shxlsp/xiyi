"use strict";
// 逻辑实体：纯数据结构（方案 4.6.1）。**不用 Cocos 节点做逻辑实体**——
// 领域层零 cc 依赖，才能无头跑模拟；表现层按 entity.id 同步池化节点。
Object.defineProperty(exports, "__esModule", { value: true });
exports.createEntity = createEntity;
exports.playAction = playAction;
exports.setBaseAction = setBaseAction;
function createEntity(id, kind, refId, skin) {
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
    };
}
/** 播一个一次性动作（攻击 / 受击），播完自动回 baseAction。 */
function playAction(e, action, lock) {
    e.action = action;
    e.actionTime = 0;
    e.actionLock = lock;
}
/** 设基础动作（待机 / 移动）。没有一次性动作在播时立即生效。 */
function setBaseAction(e, action) {
    e.baseAction = action;
    if (e.actionLock <= 0) {
        if (e.action !== action) {
            e.action = action;
            e.actionTime = 0;
        }
    }
}
