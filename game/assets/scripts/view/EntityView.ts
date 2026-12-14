// 实体表现（工作流 B10）：按 entity.id 同步池化节点，只读领域状态。
//
// 关键帧 + 代码补间（美术线已定）：每个动作 1–2 帧，12fps 切帧；位移走 alpha 插值。
// 表现层不改领域数据，也不自己算战斗逻辑。
import { Color, Node, Sprite } from 'cc';
import { Res } from '../core/Res';
import { AssetInfo, FrameInfo } from '../core/Manifest';
import { FILL_CONTENT, VIEW_SKINS } from './ViewAssets';

/** 循环播放的动作；其余动作播到最后一帧停住（攻击 / 受击 / 死亡） */
const LOOP_ACTIONS: { [action: string]: boolean } = { idle: true, move: true };

export class EntityView {
    readonly node: Node;
    readonly skin: string;

    private sprite: Sprite;
    private frames = new Map<string, string[]>();
    private fps = 12;
    private frameW = 0;
    private frameH = 0;
    private curFrame = '';
    private baseScale = 1;
    private bar: Sprite | null = null;
    /** 是否已经加过头顶血条（池化复用时不要重复加） */
    barReady = false;

    constructor (skin: string, parent: Node) {
        const asset = Res.assetBySkin(skin);
        if (!asset) throw new Error(`清单里没有资产: ${skin}`);
        this.skin = skin;
        this.fps = asset.fps || 12;
        this.collectFrames(asset);

        const first = asset.frames.length ? asset.frames[0] : null;
        if (!first) throw new Error(`资产没有帧: ${skin}`);
        this.frameW = first.rect.w;
        this.frameH = first.rect.h;

        const node = Res.sprite(first.name, parent);
        if (!node) throw new Error(`贴图没加载: ${skin}`);
        this.node = node;
        this.sprite = node.getComponent(Sprite) as Sprite;
        this.curFrame = first.name;
    }

    private collectFrames (asset: AssetInfo): void {
        const byAction = new Map<string, FrameInfo[]>();
        for (let i = 0; i < asset.frames.length; i++) {
            const f = asset.frames[i];
            const key = f.action || 'idle';
            let list = byAction.get(key);
            if (!list) {
                list = [];
                byAction.set(key, list);
            }
            list.push(f);
        }
        byAction.forEach((list, key) => {
            list.sort((a, b) => a.index - b.index);
            const names: string[] = [];
            for (let i = 0; i < list.length; i++) names.push(list[i].name);
            this.frames.set(key, names);
        });
    }

    /** 按动作 + 动作内时间选帧。 */
    apply (action: string, actionTime: number): void {
        let list = this.frames.get(action);
        if (!list) list = this.frames.get('idle');
        if (!list || !list.length) return;
        let i = Math.floor(actionTime * this.fps);
        if (i < 0) i = 0;
        if (LOOP_ACTIONS[action]) i = i % list.length;
        else if (i >= list.length) i = list.length - 1;
        const name = list[i];
        if (name === this.curFrame) return;
        const sf = Res.frame(name);
        if (!sf) return;
        this.sprite.spriteFrame = sf;
        this.curFrame = name;
    }

    setPosition (x: number, y: number): void {
        this.node.setPosition(x, y, 0);
    }

    /** 朝向翻面（1 右 / -1 左）。 */
    setFlip (flip: number): void {
        const s = this.node.scale;
        const sx = Math.abs(s.x) * (flip < 0 ? -1 : 1);
        if (s.x !== sx) this.node.setScale(sx, s.y, 1);
    }

    setScale (scale: number): void {
        this.baseScale = scale;
        this.node.setScale(scale, scale, 1);
    }

    /** 受击闪白的近似（第三包）：Sprite 颜色无法过曝，用短暂放大弹跳 + 暖白染色代替。 */
    setPop (mult: number): void {
        const s = this.node.scale;
        const sign = s.x < 0 ? -1 : 1;
        this.node.setScale(sign * this.baseScale * mult, this.baseScale * mult, 1);
    }

    /** 敌人头顶小血条（用真实 UI 贴图 + FILLED 裁切，不自己画）。 */
    addHpBar (width: number): void {
        const asset = Res.assetBySkin(VIEW_SKINS.fillCommon);
        const name = asset ? Res.firstFrameName(asset) : null;
        if (!name) return;
        const barNode = Res.sprite(name, this.node, 0, this.frameH + 8, 1);
        if (!barNode) return;
        const sp = barNode.getComponent(Sprite) as Sprite;
        sp.type = Sprite.Type.FILLED;
        sp.fillType = Sprite.FillType.HORIZONTAL;
        sp.fillStart = 0;
        sp.fillRange = 1;
        // 填充贴图的内容区是 476×28（实测），缩到目标尺寸
        barNode.setScale(width / FILL_CONTENT.w, 4 / FILL_CONTENT.h, 1);
        this.bar = sp;
        this.barReady = true;
    }

    /**
     * 受击动画变换（第八包）：挤压缩放（sx 横向拉伸 / sy 纵向压扁）+ 抖动旋转。
     * 只改节点变换，不动 domain；每帧 sync 末尾由 BattleView 决定是否调用，
     * 无受击时传 (1,1,0) 复位。池化 hide() 也复位防残留。
     */
    setHitTransform (sx: number, sy: number, angle: number): void {
        const s = this.node.scale;
        const sign = s.x < 0 ? -1 : 1;
        this.node.setScale(sign * this.baseScale * sx, this.baseScale * sy, 1);
        this.node.angle = angle;
    }

    /** 染色（无敌期闪烁等）；传 null 恢复原色。 */
    setTint (color: Color | null): void {
        this.sprite.color = color || Color.WHITE;
    }

    setHp (ratio: number): void {
        if (!this.bar) return;
        const r = ratio < 0 ? 0 : (ratio > 1 ? 1 : ratio);
        if (this.bar.fillRange !== r) this.bar.fillRange = r;
    }

    /** 回收：移到屏幕外隐藏（不用 active=false，GDD 16.2 的硬约束）。 */
    hide (): void {
        this.node.setPosition(0, -99999, 0);
        this.node.setScale(this.baseScale, this.baseScale, 1);
        this.node.angle = 0;
        this.sprite.color = Color.WHITE;
        if (this.bar) this.bar.fillRange = 1;
    }

    destroy (): void {
        this.node.destroy();
    }
}
