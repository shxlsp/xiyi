// 交付层清单 art/game/manifest.json 的类型定义。
// 这份清单由 tools/manifest.mjs + tools/pack-game.mjs 生成，是开发侧读美术资产的唯一入口。

export interface FrameRect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface FrameInfo {
    /** 帧名，全局唯一，如 char_axi_idle_00 */
    name: string;
    /** 动作名（精灵才有），如 idle / move / attack / hit / death */
    action: string | null;
    /** 该动作内的帧序号 */
    index: number;
    /** 所在图片，相对 art/game，如 atlas/char.png 或 scene/bg/qiantan/bg_qiantan.png */
    file: string;
    /** 在图片里的矩形，左上角原点（与引擎 SpriteFrame.rect 一致，已实测） */
    rect: FrameRect;
}

export interface BasinInfo {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    rot: number;
}

export interface AssetInfo {
    /** 资产 id，如 axi / qiantan / boss_bar */
    id: string;
    /** 分层：char / enemy_s / enemy_e / enemy_b / fx / icon / deco / prop / proj / hud / ui / ill / bg / mask / water / summon / illf / gacha / uic */
    tier: string;
    /** trial（试产）/ final（定稿） */
    stage: string;
    /** keyframe（关键帧 + 代码补间）/ null（单帧） */
    mode: string | null;
    fps: number;
    size: [number, number];
    /** 锚点，如精灵 [0.5, 1] = 脚底中心 */
    anchor: [number, number];
    frames: FrameInfo[];
    /** 精灵的动作列表 */
    actions?: string[];
    /** 低洼遮罩的水域几何（逻辑坐标，原点 = 战场中心） */
    basins?: BasinInfo[];
    /** 低洼遮罩的水域占比（%） */
    coveragePct?: number;
    /** 水面贴图是否可平铺 */
    tileable?: boolean;
    water?: unknown;
}

export interface AtlasInfo {
    name: string;
    image: string;
    size: [number, number];
    frameCount: number;
}

export interface Manifest {
    version: string;
    generatedAt: string;
    specVersion: string;
    note: string;
    design: {
        screen: [number, number];
        battlefield: [number, number];
        origin: string;
        pixelPerLogicUnit: number;
    };
    fps: number;
    anchors: Record<string, [number, number]>;
    atlases: AtlasInfo[];
    assets: AssetInfo[];
}
