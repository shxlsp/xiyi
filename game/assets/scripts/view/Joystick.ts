// 摇杆输入（工作流 B3 的表现侧）：屏幕触摸 → InputState 命令。
//
// 领域层不读屏幕坐标，只收方向（长度 ≤ 1）；这里把触摸位置转成战场/画布坐标，
// 用 Camera.screenToWorld + UITransform.convertToNodeSpaceAR，不依赖画布节点放在哪。
// 鼠标在 web 上会被引擎模拟成触摸事件（input.ts 的 _simulateEventTouch），所以只订 TOUCH_*。
import {
    Camera, EventTouch, Input, Node, UITransform, Vec2, Vec3, input, view,
} from 'cc';
import { Res } from '../core/Res';
import { VIEW_SKINS } from './ViewAssets';

export type StickChange = (x: number, y: number) => void;

export class Joystick {
    /** 死区（设计单位，配置 core.joystick.deadzone 注入） */
    deadzone = 8;
    /** 起手区域：屏幕下方比例（配置 core.joystick.zoneRatio 注入），上方触摸不触发 */
    zoneRatio = 0.4;
    private enabled = true;
    readonly node: Node;
    private knob: Node;
    private rootUt: UITransform;
    private camera: Camera;
    private maxRadius: number;
    private onChange: StickChange;
    private active = false;
    private touchId = -1;
    private baseX = 0;
    private baseY = 0;
    private tmpWorld = new Vec3();
    private tmpLocal = new Vec3();

    constructor (parent: Node, camera: Camera, maxRadius: number, onChange: StickChange) {
        this.camera = camera;
        this.maxRadius = maxRadius;
        this.onChange = onChange;
        this.rootUt = parent.getComponent(UITransform) as UITransform;

        const baseAsset = Res.assetBySkin(VIEW_SKINS.joystickBase);
        const knobAsset = Res.assetBySkin(VIEW_SKINS.joystickKnob);
        const baseName = baseAsset ? Res.firstFrameName(baseAsset) : null;
        const knobName = knobAsset ? Res.firstFrameName(knobAsset) : null;
        if (!baseName || !knobName) throw new Error('摇杆贴图缺失');

        const base = Res.sprite(baseName, parent, 0, -99999, 1);
        if (!base) throw new Error('摇杆底座贴图没加载');
        this.node = base;
        const knob = Res.sprite(knobName, base, 0, 0, 1);
        if (!knob) throw new Error('摇杆摇柄贴图没加载');
        this.knob = knob;

        input.on(Input.EventType.TOUCH_START, this.onStart, this);
        input.on(Input.EventType.TOUCH_MOVE, this.onMove, this);
        input.on(Input.EventType.TOUCH_END, this.onEnd, this);
        input.on(Input.EventType.TOUCH_CANCEL, this.onEnd, this);
    }

    /** 触摸 UI 坐标 → 父节点本地坐标（与滑杆同口径，不经相机，避免适配偏移）。 */
    private toLocal (e: EventTouch, out: Vec3): Vec3 {
        const loc = e.getUILocation();
        this.tmpWorld.set(loc.x, loc.y, 0);
        return this.rootUt.convertToNodeSpaceAR(this.tmpWorld, out);
    }

    /** 开关：局外界面时关掉，否则点按钮也会拖出一个摇杆。 */
    setEnabled (v: boolean): void {
        this.enabled = v;
        if (!v && this.active) this.release();
    }

    private release (): void {
        this.active = false;
        this.touchId = -1;
        this.node.setPosition(0, -99999, 0);
        this.knob.setPosition(0, 0, 0);
        this.onChange(0, 0);
    }

    private onStart (e: EventTouch): void {
        if (!this.enabled || this.active) return;
        // 只在屏幕下方 zoneRatio 区域起手（UI 坐标原点左下），上方留给按钮
        if (e.getUILocation().y > view.getVisibleSize().height * this.zoneRatio) return;
        this.active = true;
        this.touchId = e.getID();
        const p = this.toLocal(e, this.tmpLocal);
        this.baseX = p.x;
        this.baseY = p.y;
        this.node.setPosition(this.baseX, this.baseY, 0);
        this.knob.setPosition(0, 0, 0);
        this.onChange(0, 0);
    }

    private onMove (e: EventTouch): void {
        if (!this.active || e.getID() !== this.touchId) return;
        const p = this.toLocal(e, this.tmpLocal);
        let dx = p.x - this.baseX;
        let dy = p.y - this.baseY;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len > this.maxRadius) {
            // 浮动跟随：拖出半径后底座追手指，任意位置起手都能持续转向
            this.baseX = p.x - (dx / len) * this.maxRadius;
            this.baseY = p.y - (dy / len) * this.maxRadius;
            this.node.setPosition(this.baseX, this.baseY, 0);
            dx = (dx / len) * this.maxRadius;
            dy = (dy / len) * this.maxRadius;
        }
        this.knob.setPosition(dx, dy, 0);
        if (len < this.deadzone) { this.onChange(0, 0); return; }
        this.onChange(dx / this.maxRadius, dy / this.maxRadius);
    }

    private onEnd (e: EventTouch): void {
        if (!this.active || e.getID() !== this.touchId) return;
        this.release();
    }

    isActive (): boolean {
        return this.active;
    }

    destroy (): void {
        input.off(Input.EventType.TOUCH_START, this.onStart, this);
        input.off(Input.EventType.TOUCH_MOVE, this.onMove, this);
        input.off(Input.EventType.TOUCH_END, this.onEnd, this);
        input.off(Input.EventType.TOUCH_CANCEL, this.onEnd, this);
        this.node.destroy();
    }
}
