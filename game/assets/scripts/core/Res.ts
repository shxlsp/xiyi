// 资源层：清单（manifest.json）+ 贴图 → 运行时 SpriteFrame 缓存。
//
// 关键约定（2026-12-10 实测，见《汐翼-开发计划与技术方案.md》13.3）：
//   1. 按路径加载必须带子资源后缀：<path>/texture → Texture2D，<path>/spriteFrame → SpriteFrame，
//      主路径 <path> 只有 cc.ImageAsset。
//   2. 统一走 Texture2D + 清单 rect 运行时切帧，不直接用导入器生成的 SpriteFrame——
//      导入器会按 trimType=auto 裁掉透明边，遮罩这类「大部分透明」的图会被裁小导致对位错。
//   3. 清单 rect 是左上角原点，与 SpriteFrame.rect 一致，直接用，不要翻转 Y。
import {
    JsonAsset, Layers, Node, Rect, Size, Sprite, SpriteFrame, Texture2D,
    UITransform, Vec2, resources,
} from 'cc';
import { AssetInfo, FrameInfo, Manifest } from './Manifest';

/** 'atlas/char.png' → 'atlas/char/texture' */
function texturePathOf(file: string): string {
    return file.replace(/\.(png|jpg|jpeg|webp)$/i, '') + '/texture';
}

function load<T>(path: string, type: new () => T): Promise<T> {
    return new Promise((resolve, reject) => {
        resources.load(path, type as any, (err: Error | null, asset: T) => {
            if (err || !asset) reject(err || new Error(`加载失败: ${path}`));
            else resolve(asset);
        });
    });
}

export class Res {
    static manifest: Manifest | null = null;

    /** 帧名 → { 资产, 帧 } */
    private static frameIndex = new Map<string, { asset: AssetInfo; frame: FrameInfo }>();
    /** tier → 资产列表 */
    private static tierIndex = new Map<string, AssetInfo[]>();
    /** 图片路径（manifest 里的 file）→ 贴图 */
    private static textures = new Map<string, Texture2D>();
    /** 帧名 → 运行时 SpriteFrame */
    private static spriteFrames = new Map<string, SpriteFrame>();
    private static loadMs = 0;

    /** 加载清单并建索引。只做一次。 */
    static async loadManifest (): Promise<Manifest> {
        if (this.manifest) return this.manifest;
        const t0 = Date.now();
        const json = await load<JsonAsset>('manifest', JsonAsset);
        const m = json.json as Manifest;
        this.manifest = m;
        for (const a of m.assets) {
            let list = this.tierIndex.get(a.tier);
            if (!list) { list = []; this.tierIndex.set(a.tier, list); }
            list.push(a);
            for (const f of a.frames) this.frameIndex.set(f.name, { asset: a, frame: f });
        }
        this.loadMs = Date.now() - t0;
        return m;
    }

    /**
     * 并行加载若干张贴图（file 用清单里的原值，如 'atlas/char.png'）。已加载的跳过。
     * 注意：这里刻意不用 `[...new Set(files)]`——3.8.8 的构建压缩器会把它改写成
     * `[].concat(new Set(files))`，而 concat 不会展开 Set，运行时直接炸（2026-12-10 实测）。
     */
    static async loadTextures (files: string[]): Promise<void> {
        const seen = new Set<string>();
        const todo: string[] = [];
        for (const f of files) {
            if (typeof f !== 'string' || seen.has(f) || this.textures.has(f)) continue;
            seen.add(f);
            todo.push(f);
        }
        await Promise.all(todo.map(async (f) => {
            const tex = await load<Texture2D>(texturePathOf(f), Texture2D);
            this.textures.set(f, tex);
        }));
    }

    /** 加载某张图集（按图集名，如 'char' / 'fx_a' / 'ui'）。 */
    static async loadAtlas (name: string): Promise<void> {
        await this.loadTextures([`atlas/${name}.png`]);
    }

    static tier (tier: string): AssetInfo[] {
        return this.tierIndex.get(tier) || [];
    }

    static asset (tier: string, id: string): AssetInfo | null {
        const list = this.tierIndex.get(tier);
        if (!list) return null;
        return list.find((a) => a.id === id) || null;
    }

    static frameInfo (frameName: string): { asset: AssetInfo; frame: FrameInfo } | null {
        return this.frameIndex.get(frameName) || null;
    }

    /** 取（或首次创建）某帧的 SpriteFrame。贴图没加载时返回 null。 */
    static frame (frameName: string): SpriteFrame | null {
        const cached = this.spriteFrames.get(frameName);
        if (cached) return cached;
        const hit = this.frameIndex.get(frameName);
        if (!hit) return null;
        const tex = this.textures.get(hit.frame.file);
        if (!tex) return null;
        const sf = new SpriteFrame();
        sf.texture = tex;
        sf.rect = new Rect(hit.frame.rect.x, hit.frame.rect.y, hit.frame.rect.w, hit.frame.rect.h);
        sf.originalSize = new Size(hit.frame.rect.w, hit.frame.rect.h);
        sf.offset = new Vec2(0, 0);
        sf.packable = false;
        this.spriteFrames.set(frameName, sf);
        return sf;
    }

    /** 按帧名建一个 Sprite 节点（锚点取清单里的资产锚点）。 */
    static sprite (frameName: string, parent: Node | null, x = 0, y = 0, scale = 1): Node | null {
        const sf = this.frame(frameName);
        const hit = this.frameIndex.get(frameName);
        if (!sf || !hit) return null;
        const node = new Node(frameName);
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        ut.setContentSize(hit.frame.rect.w, hit.frame.rect.h);
        // 清单里的锚点是图像坐标（y 向下，1 = 图的最底边 = 脚底），Cocos 的 anchorPoint y 向上，
        // 所以要翻一下；不翻的话精灵会整个挂在节点位置下方，头顶血条和逻辑坐标全错位。
        ut.anchorPoint = new Vec2(hit.asset.anchor[0], 1 - hit.asset.anchor[1]);
        const sp = node.addComponent(Sprite);
        sp.sizeMode = Sprite.SizeMode.CUSTOM;
        sp.spriteFrame = sf;
        node.setPosition(x, y, 0);
        node.setScale(scale, scale, 1);
        if (parent) parent.addChild(node);
        return node;
    }

    /** 某资产的首帧名（没有 action 时用第 0 帧；有 action 时取该动作第 0 帧）。 */
    static firstFrameName (asset: AssetInfo, action?: string): string | null {
        if (!asset.frames.length) return null;
        if (action) {
            const f = asset.frames.find((x) => x.action === action && x.index === 0);
            if (f) return f.name;
        }
        return asset.frames[0].name;
    }

    /** 资源键 'tier:id' → 资产。表现层与配置表之间只通过这个键关联。 */
    static assetBySkin (skin: string): AssetInfo | null {
        const i = skin.indexOf(':');
        if (i <= 0) return null;
        return this.asset(skin.slice(0, i), skin.slice(i + 1));
    }

    /** 某资产某动作的帧名，按 index 升序。 */
    static actionFrames (asset: AssetInfo, action: string): string[] {
        const list: FrameInfo[] = [];
        for (let i = 0; i < asset.frames.length; i++) {
            const f = asset.frames[i];
            if (f.action === action) list.push(f);
        }
        list.sort((a, b) => a.index - b.index);
        const out: string[] = [];
        for (let i = 0; i < list.length; i++) out.push(list[i].name);
        return out;
    }

    /** 一批资产用到的图片文件（去重，保持顺序）。 */
    static filesOf (assets: (AssetInfo | null)[]): string[] {
        const seen = new Set<string>();
        const out: string[] = [];
        for (let i = 0; i < assets.length; i++) {
            const a = assets[i];
            if (!a) continue;
            for (let k = 0; k < a.frames.length; k++) {
                const file = a.frames[k].file;
                if (seen.has(file)) continue;
                seen.add(file);
                out.push(file);
            }
        }
        return out;
    }

    /**
     * 按资源键加载贴图。返回清单里找不到的键（调用方决定是否报错——启动期缺资产必须报错）。
     */
    static async loadSkins (skins: string[]): Promise<string[]> {
        const assets: AssetInfo[] = [];
        const missing: string[] = [];
        for (let i = 0; i < skins.length; i++) {
            const a = this.assetBySkin(skins[i]);
            if (a) assets.push(a);
            else missing.push(skins[i]);
        }
        await this.loadTextures(this.filesOf(assets));
        return missing;
    }

    static stats () {
        return {
            manifestVersion: this.manifest?.version ?? null,
            assets: this.manifest?.assets.length ?? 0,
            frames: this.frameIndex.size,
            atlases: this.manifest?.atlases.length ?? 0,
            texturesLoaded: this.textures.size,
            spriteFramesBuilt: this.spriteFrames.size,
            manifestLoadMs: this.loadMs,
        };
    }
}
