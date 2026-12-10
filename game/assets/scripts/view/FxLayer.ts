// 特效层：命中 / 死亡 / 升级这些一次性特效，按皮肤池化，播完回收。
import { Node, Sprite } from 'cc';
import { ObjectPool } from '../core/ObjectPool';
import { Res } from '../core/Res';
import { AssetInfo } from '../core/Manifest';

interface FxItem {
    skin: string;
    node: Node;
    sprite: Sprite;
    frames: string[];
    fps: number;
    t: number;
}

export class FxLayer {
    readonly node: Node;
    private pools = new Map<string, ObjectPool<FxItem>>();
    private active: FxItem[] = [];

    constructor (parent: Node) {
        this.node = new Node('fx');
        parent.addChild(this.node);
    }

    private poolOf (skin: string): ObjectPool<FxItem> {
        const cached = this.pools.get(skin);
        if (cached) return cached;
        const asset = Res.assetBySkin(skin);
        if (!asset) throw new Error(`清单里没有特效资产: ${skin}`);
        const frames: string[] = [];
        for (let i = 0; i < asset.frames.length; i++) frames.push(asset.frames[i].name);
        const pool = new ObjectPool<FxItem>(
            () => this.create(skin, asset, frames),
            (it) => it.node.setPosition(0, -99999, 0),
        );
        this.pools.set(skin, pool);
        return pool;
    }

    private create (skin: string, asset: AssetInfo, frames: string[]): FxItem {
        const node = Res.sprite(frames[0], this.node, 0, -99999, 1);
        if (!node) throw new Error(`特效贴图没加载: ${skin}`);
        return {
            skin,
            node,
            sprite: node.getComponent(Sprite) as Sprite,
            frames,
            fps: asset.fps || 12,
            t: 0,
        };
    }

    /** 在 (x, y) 播一次。 */
    play (skin: string, x: number, y: number, scale: number): void {
        const it = this.poolOf(skin).acquire();
        it.t = 0;
        it.node.setPosition(x, y, 0);
        it.node.setScale(scale, scale, 1);
        this.active.push(it);
    }

    tick (dt: number): void {
        const list = this.active;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            it.t += dt;
            const idx = Math.floor(it.t * it.fps);
            if (idx >= it.frames.length) {
                const pool = this.pools.get(it.skin);
                if (pool) pool.release(it);
                continue;
            }
            const sf = Res.frame(it.frames[idx]);
            if (sf) it.sprite.spriteFrame = sf;
            list[w++] = it;
        }
        list.length = w;
    }

    destroy (): void {
        this.node.destroy();
    }
}
