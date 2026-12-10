// 探针脚本：验证「运行时建节点是否渲染」+「图集 JSON + 贴图 → 运行时切 SpriteFrame」
import {
    _decorator, Component, Node, Sprite, SpriteFrame, Texture2D, Rect, Size, Vec2,
    UITransform, Layers, resources, JsonAsset, Label, director, Color,
} from 'cc';
const { ccclass } = _decorator;

interface AtlasFrame { name: string; x: number; y: number; w: number; h: number; }
interface AtlasData { image: string; size: number[]; frames: AtlasFrame[]; }

@ccclass('Probe')
export class Probe extends Component {
    private result: any = { steps: [] as string[], errors: [] as string[] };
    private pending = 0;
    private atlasJson: AtlasData | null = null;
    private atlasTex: Texture2D | null = null;
    private atlasBuilt = false;

    start () {
        const steps = this.result.steps as string[];
        steps.push('start');
        const ut = this.node.getComponent(UITransform);
        this.result.canvasSize = ut ? [ut.width, ut.height] : null;
        this.result.parentName = this.node.parent ? this.node.parent.name : null;

        // A) 单图：按子资源路径拿导入器生成的 SpriteFrame
        this.pending++;
        resources.load('probe/single/spriteFrame', SpriteFrame, (err, sf) => {
            this.pending--;
            if (err) (this.result.errors as string[]).push('single/spriteFrame: ' + (err.message || String(err)));
            else {
                steps.push(`single SpriteFrame ${sf!.originalSize.width}x${sf!.originalSize.height}`);
                this.addSpriteNode('single', sf!, 0, 250);
            }
            this.checkDone();
        });

        // A2) 对照组：同一张图，但 meta 由编辑器生成（不写脚本 meta）
        this.pending++;
        resources.load('probe/editor/spriteFrame', SpriteFrame, (err, sf) => {
            this.pending--;
            if (err) (this.result.errors as string[]).push('editor/spriteFrame: ' + (err.message || String(err)));
            else {
                steps.push(`editor SpriteFrame ${sf!.originalSize.width}x${sf!.originalSize.height}`);
                this.addSpriteNode('editor', sf!, 0, 400);
            }
            this.checkDone();
        });

        // A3) 反例：主路径只有 ImageAsset，按 SpriteFrame 加载应当失败（记录下来）
        this.pending++;
        resources.load('probe/single', SpriteFrame, (err) => {
            this.pending--;
            this.result.mainPathAsSpriteFrame = err ? 'FAIL（预期）' : 'OK（意外）';
            this.checkDone();
        });

        // B) 图集：JSON + 整张贴图 → 运行时切 SpriteFrame
        //    路径口径（实测）：'<path>/texture' → Texture2D；'<path>/spriteFrame' → SpriteFrame
        this.pending++;
        resources.load('probe/atlas_frames', JsonAsset, (err, json) => {
            this.pending--;
            if (err) (this.result.errors as string[]).push('atlas_frames: ' + (err.message || String(err)));
            else {
                this.atlasJson = json!.json as AtlasData;
                steps.push(`atlas.json frames=${this.atlasJson.frames.length} size=${this.atlasJson.size.join('x')}`);
            }
            this.checkDone();
        });

        this.pending++;
        resources.load('probe/atlas/spriteFrame', SpriteFrame, (err, sf) => {
            this.pending--;
            if (err) (this.result.errors as string[]).push('atlas/spriteFrame: ' + (err.message || String(err)));
            else {
                this.atlasTex = sf!.texture;
                steps.push(`atlas via spriteFrame texture=${sf!.texture.width}x${sf!.texture.height}`);
                this.result.atlasViaSpriteFrame = true;
            }
            this.checkDone();
        });

        this.pending++;
        resources.load('probe/atlas/texture', Texture2D, (err, tex) => {
            this.pending--;
            if (err) (this.result.errors as string[]).push('atlas/texture: ' + (err.message || String(err)));
            else {
                this.result.atlasViaTexturePath = `${tex!.width}x${tex!.height}`;
                if (!this.atlasTex) this.atlasTex = tex!;
                steps.push(`atlas via /texture ${tex!.width}x${tex!.height}`);
            }
            this.checkDone();
        });
    }

    private checkDone () {
        if (this.pending > 0) return;
        this.buildAtlas();
        if (this.result.reported) return;
        this.result.reported = true;
        // 等若干帧，确认真的画出来了
        this.scheduleOnce(() => this.report(), 0.6);
    }

    private buildAtlas () {
        if (this.atlasBuilt || !this.atlasJson || !this.atlasTex) return;
        this.atlasBuilt = true;
        const picks = this.atlasJson.frames.slice(0, 12);
        picks.forEach((f, i) => {
            const sf = new SpriteFrame();
            sf.texture = this.atlasTex!;
            sf.rect = new Rect(f.x, f.y, f.w, f.h);
            sf.originalSize = new Size(f.w, f.h);
            sf.offset = new Vec2(0, 0);
            sf.packable = false;
            const col = i % 6;
            const row = Math.floor(i / 6);
            this.addSpriteNode(f.name, sf, -300 + col * 120, 80 - row * 140);
        });
        this.result.atlasNodes = picks.length;
        this.result.atlasFirstFrame = picks[0];
    }

    private addSpriteNode (name: string, sf: SpriteFrame, x: number, y: number): Node {
        const node = new Node(name);
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        ut.setContentSize(sf.originalSize.width, sf.originalSize.height);
        const sp = node.addComponent(Sprite);
        sp.sizeMode = Sprite.SizeMode.CUSTOM;
        sp.spriteFrame = sf;
        node.setPosition(x, y, 0);
        this.node.addChild(node);
        return node;
    }

    private report () {
        const labelNode = new Node('label');
        labelNode.layer = Layers.Enum.UI_2D;
        labelNode.addComponent(UITransform).setContentSize(600, 60);
        const label = labelNode.addComponent(Label);
        label.string = (this.result.errors as string[]).length === 0 ? 'PROBE OK' : 'PROBE ERROR';
        label.fontSize = 40;
        label.color = new Color(255, 255, 255, 255);
        labelNode.setPosition(0, -260, 0);
        this.node.addChild(labelNode);

        this.result.children = this.node.children.length;
        this.result.totalFrames = director.getTotalFrames();
        try { this.result.gfxAPI = (director.root as any).device.gfxAPI; } catch (e) { this.result.gfxAPI = 'n/a'; }
        const el = (globalThis as any).document.createElement('div');
        el.id = 'probe-result';
        el.textContent = JSON.stringify(this.result);
        (globalThis as any).document.body.appendChild(el);
    }
}
