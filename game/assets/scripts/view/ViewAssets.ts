// 表现层用到的美术资产（资源键 'tier:id'）。
//
// 领域层与配置表只写「角色 / 敌人 / 子弹 / 掉落」的资源键；HUD、特效、按钮这些
// 纯表现的东西集中在这里，方便统一换成另一套皮肤。
export const VIEW_SKINS = {
    /** 命中特效 */
    fxHit: 'fx:mingzhong',
    /** 敌人死亡（消散成水雾，符合合规） */
    fxDeath: 'fx:siwang',
    /** 升级 */
    fxLevelUp: 'fx:shengji',
    /** 治疗鱼回血 */
    fxHeal: 'fx:zhiliao',
    /** 玩家血条底框 + 填充 */
    hudHpFrame: 'hud:hp_bar',
    fillHp: 'uic:uic_bar_fill_hp',
    /** 经验条底框 + 填充 */
    hudExpFrame: 'hud:exp_bar',
    fillExp: 'uic:uic_bar_fill_exp',
    /** 敌人头顶小血条 */
    fillCommon: 'uic:uic_bar_fill_common',
    hudPause: 'hud:btn_pause',
    /** 潮主血条底框 + 填充 */
    hudBossFrame: 'hud:boss_bar',
    fillBoss: 'uic:uic_bar_fill_boss',
    /** 技能图标槽（局内技能条） */
    hudSkillSlot: 'hud:skill_slot',
    joystickBase: 'hud:joystick_base',
    joystickKnob: 'hud:joystick_knob',
    /** 结算面板按钮 */
    btnMain: 'uic:uic_btn_main_normal',
    /** 潮位条（竖置）+ 潮位图标 */
    hudTideGauge: 'hud:tide_gauge',
    hudIconTide: 'hud:icon_tide',
    /** 翼能格：空槽 / 满槽 / 图标 */
    hudWingEmpty: 'hud:wing_cell_empty',
    hudWingFull: 'hud:wing_cell_full',
    hudIconWing: 'hud:icon_wing',
    /** 预警贴图（红 = 危险 / 绿 = 安全 / 白 = 中立 / 条 = 长条预警） */
    fxYujingHong: 'fx:yujing_hong',
    fxYujingLv: 'fx:yujing_lv',
    fxYujingBai: 'fx:yujing_bai',
    fxYujingTiao: 'fx:yujing_tiao',
    /** 沉潮【引潮】漩涡 */
    fxVortex: 'fx:xuanwo',
    /** 礁石（通用障碍物） */
    propRock: 'prop:jiaoshi',
    /** 篝火休息点（燃烧 / 熄灭） */
    propCampfire: 'prop:gouhuo',
    propCampfireOut: 'prop:gouhuo_xi',
    /** 骨墙段（A / B 交替拼接） */
    propBoneWall: 'prop:guqiang',
    propBoneWallB: 'prop:guqiang_b',
};

/** 表现层用到的全部资源键（启动时一次性加载）。 */
export function viewSkinList (): string[] {
    const out: string[] = [];
    for (const k in VIEW_SKINS) out.push((VIEW_SKINS as any)[k] as string);
    return out;
}

// ── 底框镂空区（2026-12-10 用 tools/png.mjs 实测 PNG 得出，不是猜的） ──
// 填充条要正好落在底框的洞里：洞的 x/y 是图像坐标（y 向下），w/h 是洞的尺寸。
export const FRAME_HOLES: { [skin: string]: { x: number; y: number; w: number; h: number } } = {
    'hud:hp_bar': { x: 26, y: 9, w: 268, h: 14 },
    'hud:exp_bar': { x: 35, y: 8, w: 411, h: 15 },
    'hud:boss_bar': { x: 56, y: 18, w: 326, h: 20 },
};

/** 填充贴图的内容区（实测：480×32 的填充条内容在 x 2..478 / y 2..30）。 */
export const FILL_CONTENT = { w: 476, h: 28 };
