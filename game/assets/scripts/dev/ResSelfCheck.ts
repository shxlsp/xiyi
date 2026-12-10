// dev 专用：资源自检画廊（从正式入口拆出来的，不进发布包）。
//
// 用途：验证「清单 + 图集 + 运行时切帧 + 锚点对位」这一整条资源层能不能跑通真图，
// 并把统计写进 #probe-result，供 tools/cocos-runtime-check.mjs 无头读取。
// 入口：dev 场景（assets/scenes/dev.scene），URL 带 ?mode=selfcheck。
import {
    _decorator, Component, Node, UITransform, director,
} from 'cc';
import { Res } from '../core/Res';
import { Ui } from '../core/Ui';
import { AssetInfo } from '../core/Manifest';

const { ccclass } = _decorator;

interface Showcase {
    bg: AssetInfo | null;
    chars: AssetInfo[];
    es: AssetInfo[];
    ee: AssetInfo[];
    fx: AssetInfo[];
    hud: (AssetInfo | null)[];
    uic: (AssetInfo | null)[];
}

@ccclass('ResSelfCheck')
export class ResSelfCheck extends Component {
    private result: any = { steps: [] as string[], errors: [] as string[] };
    private t0 = Date.now();
    private infoLabel: Node | null = null;

    async start () {
        const steps = this.result.steps as string[];
        const errors = this.result.errors as string[];
        try {
            steps.push('start');
            const m = await Res.loadManifest();
            steps.push(`manifest v${m.version} assets=${m.assets.length} atlases=${m.atlases.length}`);
            this.result.design = m.design;

            // 1) 先定要展示哪些资产，再从清单里收集它们用到的图片，按需加载贴图。
            //    不硬编码图集名——资产换了图集分组也不会漏加载。
            const show = this.collectShowcase();
            const files: string[] = [];
            const need = (a: AssetInfo | null, action?: string) => {
                if (!a) return;
                const name = Res.firstFrameName(a, action);
                if (!name) return;
                const hit = Res.frameInfo(name);
                if (hit) files.push(hit.frame.file);
            };
            need(show.bg);
            show.chars.forEach((a) => need(a, 'idle'));
            show.es.forEach((a) => need(a, 'idle'));
            show.ee.forEach((a) => need(a, 'idle'));
            show.fx.forEach((a) => need(a));
            show.hud.forEach((a) => need(a));
            show.uic.forEach((a) => need(a));

            await Res.loadTextures(files);
            steps.push(`textures=${Res.stats().texturesLoaded} files=${files.length}`);

            this.buildGallery(show);
            steps.push(`gallery children=${this.node.children.length}`);
        } catch (e: any) {
            const msg = String(e && e.message ? e.message : e);
            errors.push(msg);
            console.error('[ResSelfCheck] ' + msg + '\n' + String(e && e.stack ? e.stack : ''));
        }
        this.scheduleOnce(() => this.report(), 0.6);
    }

    /** 挑自检画廊要展示的资产。 */
    private collectShowcase (): Showcase {
        return {
            bg: Res.asset('bg', 'qiantan'),
            chars: Res.tier('char'),
            es: Res.tier('enemy_s'),
            ee: Res.tier('enemy_e'),
            fx: Res.tier('fx').slice(0, 4),
            hud: ['boss_bar', 'tide_gauge', 'btn_pause'].map((id) => Res.asset('hud', id)),
            uic: ['uic_btn_main_normal', 'uic_card_legend'].map((id) => Res.asset('uic', id)),
        };
    }

    /** 资源自检画廊：真实底图上摆真精灵，按清单锚点对位。 */
    private buildGallery (show: Showcase) {
        const root = this.node;
        let created = 0;
        let missed = 0;
        const put = (a: AssetInfo | null, x: number, y: number, scale: number, action?: string): Node | null => {
            const name = a ? Res.firstFrameName(a, action) : null;
            const node = name ? Res.sprite(name, root, x, y, scale) : null;
            if (node) created++;
            else missed++;
            return node;
        };

        // 0) 顶部标题（HUD 上方），验证中文系统字体能出字
        Ui.label('汐翼 · 资源自检', { parent: root, x: 0, y: 520, size: 30, color: 0xe8f1f2 });

        // 1) 战场底图 750×800，战场中心 = 画布中心
        put(show.bg, 0, 0, 1);

        // 2) 8 个角色 idle 首帧，两行四列，锚点脚底中心，1.6 倍放大看细节
        show.chars.forEach((a, i) => put(a, -240 + (i % 4) * 160, 200 - Math.floor(i / 4) * 180, 1.6, 'idle'));

        // 3) 小兵 7 + 潮孽 5
        show.es.forEach((a, i) => put(a, -300 + i * 100, -100, 1.3, 'idle'));
        show.ee.forEach((a, i) => put(a, -240 + i * 120, -230, 1.0, 'idle'));

        // 4) 特效 4 组首帧（中心锚点）
        show.fx.forEach((a, i) => put(a, -270 + i * 180, -330, 0.5));

        // 5) HUD：Boss 血条 / 潮位条 / 暂停按钮
        put(show.hud[0], 0, 620, 1);
        put(show.hud[1], -335, 520, 1);
        put(show.hud[2], 320, 620, 1);

        // 6) UI 组件：主按钮（带文案）+ 传说卡牌框
        const btn = put(show.uic[0], -180, -590, 1);
        if (btn) Ui.label('开始游戏', { parent: btn, x: 0, y: 0, size: 26, color: 0xffffff });
        put(show.uic[1], 260, -575, 0.65);

        // 7) 按钮上方的统计文字（数值在 report() 里补全 DrawCall）
        this.infoLabel = Ui.label('', { parent: root, x: 0, y: -485, size: 18, color: 0x9fb3bf });

        this.result.galleryNodes = created;
        this.result.galleryMissed = missed;
    }

    private report () {
        const errors = this.result.errors as string[];
        const st = Res.stats();
        let drawCalls: number | null = null;
        try { drawCalls = (director.root as any).device.numDrawCalls; } catch (e) { drawCalls = null; }

        // 结论 + 统计（按钮上方）
        Ui.label(errors.length === 0 ? '资源自检通过' : '资源自检失败', {
            parent: this.node, x: 0, y: -440, size: 28, color: errors.length === 0 ? 0x3fa796 : 0xd9534f,
        });
        if (this.infoLabel) {
            Ui.setText(this.infoLabel,
                `${st.assets} 资产 · ${st.frames} 帧 · ${st.atlases} 图集 · ${this.result.galleryNodes} 节点 · ${drawCalls ?? '-'} DrawCall`);
        }

        const ut = this.node.getComponent(UITransform);
        this.result.canvasSize = ut ? [ut.width, ut.height] : null;
        this.result.parentName = this.node.parent ? this.node.parent.name : null;
        this.result.children = this.node.children.length;
        this.result.totalFrames = director.getTotalFrames();
        this.result.res = st;
        this.result.elapsedMs = Date.now() - this.t0;
        this.result.drawCalls = drawCalls;
        try { this.result.gfxAPI = (director.root as any).device.gfxAPI; } catch (e) { this.result.gfxAPI = 'n/a'; }

        const el = (globalThis as any).document.createElement('div');
        el.id = 'probe-result';
        el.textContent = JSON.stringify(this.result);
        (globalThis as any).document.body.appendChild(el);
    }
}
