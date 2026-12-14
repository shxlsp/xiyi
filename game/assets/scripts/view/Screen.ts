// 屏幕适配（第五包重做）：竖屏设计 750×1334，两种窗口两种策略。
//
// 根因回顾（Sato 反馈「底部按钮没展示、界面在屏幕中间」）：
//   旧版恒用 FIXED_WIDTH。桌面横屏浏览器（16:9）下可见高度被压成 750×9/16 ≈ 422，
//   整套按 1334 高设计的局外 UI 挤进中间一条带，底部 tab 栏与开始按钮互相重叠/被裁；
//   且 shell 面板缓存后从不随窗口 resize 重建，改窗口大小后 tab 栏脱离屏幕底部。
//
// 新策略（弹壳特攻队等竖屏肉鸽在桌面/横屏的标准做法）：
//   · 窗口比设计更宽（横屏/宽窗口）→ SHOW_ALL：整块 750×1334 竖屏画布等比缩放居中，
//     两侧 pillarbox 留边，UI 永远完整、tab 栏永远贴画布底。
//   · 窗口比设计更窄（竖屏手机）→ FIXED_WIDTH：宽度铺满，高度随比例伸长，HUD/面板贴边。
//   · Game 每帧轮询 frame 尺寸，变化后防抖重应用策略并重建 shell / HUD 布局。
import { ResolutionPolicy, view } from 'cc';

export class Screen {
    private static designW = 750;
    private static designH = 1334;
    private static lastFrameW = 0;
    private static lastFrameH = 0;

    static apply (designW: number, designH: number): void {
        Screen.designW = designW;
        Screen.designH = designH;
        Screen.applyPolicy();
    }

    /** 按当前窗口宽高比选策略并应用。 */
    static applyPolicy (): void {
        const frame = view.getFrameSize();
        Screen.lastFrameW = frame.width;
        Screen.lastFrameH = frame.height;
        const wider = frame.height > 0
            && frame.width / frame.height > Screen.designW / Screen.designH;
        view.setDesignResolutionSize(
            Screen.designW,
            Screen.designH,
            wider ? ResolutionPolicy.SHOW_ALL : ResolutionPolicy.FIXED_WIDTH,
        );
    }

    /** 窗口尺寸是否变了（Game 轮询用；变了由调用方防抖后 applyPolicy + 重建布局）。 */
    static frameChanged (): boolean {
        const frame = view.getFrameSize();
        return Math.abs(frame.width - Screen.lastFrameW) > 1
            || Math.abs(frame.height - Screen.lastFrameH) > 1;
    }

    /** 可见区域尺寸（设计单位）。HUD/面板用它贴边，不要写死 1334。 */
    static visible (): { w: number; h: number } {
        const s = view.getVisibleSize();
        return { w: s.width, h: s.height };
    }

    /** 设计尺寸（SHOW_ALL 时 visible 即等于它）。 */
    static design (): { w: number; h: number } {
        return { w: Screen.designW, h: Screen.designH };
    }
}
