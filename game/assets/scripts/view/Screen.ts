// 屏幕适配：设计分辨率按清单里的 design.screen 来，策略固定宽度。
//
// 为什么不用工程默认（1280×720 + exactFitScreen）：默认会让「1 逻辑单位 = 1 物理像素」，
// 在 1080×2340 的真机上 750×800 的战场只占屏幕宽度的 69%，整局都偏小。
// FIXED_WIDTH 保持设计宽度 750 铺满屏幕宽，高度随设备比例伸缩——竖屏游戏的标准做法，
// 战场居中不变，HUD 贴可见区域的上下边。
import { ResolutionPolicy, view } from 'cc';

export class Screen {
    static apply (designW: number, designH: number): void {
        view.setDesignResolutionSize(designW, designH, ResolutionPolicy.FIXED_WIDTH);
    }

    /** 可见区域尺寸（设计单位）。HUD 用它贴边，不要写死 1334。 */
    static visible (): { w: number; h: number } {
        const s = view.getVisibleSize();
        return { w: s.width, h: s.height };
    }
}
