// 技能特效层：把领域层的 SkillFx 画出来（工作流 B10 的表现侧）。
//
// 领域层每步重建 world.fxFrame（环绕物 / 区域 / 召唤物 / 预警圈），并往 world.fxOnce
// 里塞一次性特效（爆发 / 雷击 / 光束 / 冲击环）。这里只读不写：
//   · 常驻物：按 id 池化一个循环播放的 fx 帧序列，缩放到领域给的半径
//   · 预警圈 / 光束 / 冲击环：用 Graphics 画（贴图里没有对应资源）
//   · 一次性物：播完回收
import { Color, Graphics, Node, Sprite } from 'cc';
import { AssetInfo } from '../core/Manifest';
import { Res } from '../core/Res';
import type { SkillFx } from '../domain/battle/systems/SkillSystem';
import type { World } from '../domain/battle/World';

interface Item {
    skin: string;
    node: Node;
    sprite: Sprite;
    frames: string[];
    fps: number;
    /** 贴图边长（取宽高较大者），用来把帧缩放到领域半径 */
    size: number;
    t: number;
}

/** 各类常驻物相对逻辑半径的贴图放大系数（贴图四周有透明留白，放大一点才读得清） */
const SCALE_ORBIT = 1.25;
const SCALE_ZONE = 1.05;
const SCALE_SUMMON = 1.5;

export class SkillFxLayer {
    readonly node: Node;
    private g: Graphics;
    /** id → 常驻物 */
    private items = new Map<number, Item>();
    private ids: number[] = [];
    private pools = new Map<string, Item[]>();
    private active: Item[] = [];
    /** 已经播过的一次性特效 id */
    private played: number[] = [];

    constructor (parent: Node) {
        this.node = new Node('skill-fx');
        parent.addChild(this.node);
        // 形状层先加，贴图盖在上面
        const shape = new Node('shapes');
        this.node.addChild(shape);
        this.g = shape.addComponent(Graphics);
    }

    private poolOf (skin: string): Item[] {
        let pool = this.pools.get(skin);
        if (!pool) {
            pool = [];
            this.pools.set(skin, pool);
        }
        return pool;
    }

    private create (skin: string): Item | null {
        const asset: AssetInfo | null = Res.assetBySkin(skin);
        if (!asset || asset.frames.length === 0) return null;
        const frames: string[] = [];
        for (let i = 0; i < asset.frames.length; i++) frames.push(asset.frames[i].name);
        const node = Res.sprite(frames[0], this.node, 0, -99999, 1);
        if (!node) return null;
        const f = asset.frames[0].rect;
        return {
            skin,
            node,
            sprite: node.getComponent(Sprite) as Sprite,
            frames,
            fps: asset.fps || 12,
            size: Math.max(f.w, f.h),
            t: 0,
        };
    }

    private acquire (skin: string): Item | null {
        const pool = this.poolOf(skin);
        const it = pool.pop() || this.create(skin);
        if (it) it.t = 0;
        return it;
    }

    private release (it: Item): void {
        it.node.setPosition(0, -99999, 0);
        this.poolOf(it.skin).push(it);
    }

    /**
     * @param offX/offY 玩家渲染插值偏移（只加在跟随玩家的环绕物 / 召唤物上，避免抖动）
     */
    sync (world: World, offX: number, offY: number, dt: number): void {
        const g = this.g;
        g.clear();

        // ── 常驻 ──
        const frame = world.fxFrame;
        const seen: number[] = [];
        for (let i = 0; i < frame.length; i++) {
            const f = frame[i];
            if (f.kind === 'telegraph') {
                this.telegraph(g, f);
                continue;
            }
            let it = this.items.get(f.id);
            if (!it) {
                const made = this.acquire(f.skin);
                if (!made) {
                    // 资产缺失：区域至少画个圈，保证技能范围看得见
                    if (f.kind === 'zone') this.zoneRing(g, f, 0x5fd6c4, 120);
                    continue;
                }
                it = made;
                this.items.set(f.id, it);
            }
            seen.push(f.id);
            const follow = f.kind === 'orbit' || f.kind === 'summon';
            it.node.setPosition(f.x + (follow ? offX : 0), f.y + (follow ? offY : 0), 0);
            const k = f.kind === 'orbit' ? SCALE_ORBIT : (f.kind === 'summon' ? SCALE_SUMMON : SCALE_ZONE);
            const s = (f.radius * 2 * k) / it.size;
            it.node.setScale(s, s, 1);
            this.animate(it, dt, true);
            if (f.kind === 'zone') {
                // 区域淡出：按剩余时间
                const a = f.maxLife > 0 ? Math.min(1, f.life / Math.min(0.5, f.maxLife)) : 1;
                this.zoneRing(g, f, 0x9fe8ff, Math.round(70 + 110 * a));
            }
        }

        // 回收本帧没出现的
        const stale: number[] = [];
        for (let i = 0; i < this.ids.length; i++) {
            if (seen.indexOf(this.ids[i]) < 0) stale.push(this.ids[i]);
        }
        for (let i = 0; i < stale.length; i++) {
            const it = this.items.get(stale[i]);
            if (it) this.release(it);
            this.items.delete(stale[i]);
        }
        this.ids = seen;

        // ── 一次性 ──
        const once = world.fxOnce;
        const now: number[] = [];
        for (let i = 0; i < once.length; i++) {
            const f = once[i];
            now.push(f.id);
            // 形状每帧重画（Graphics 每帧 clear）；贴图特效只播一次
            if (f.kind === 'beam') this.beam(g, f);
            else if (f.kind === 'ring') this.ring(g, f);
            else if (this.played.indexOf(f.id) < 0) {
                this.played.push(f.id);
                this.playOnce(f);
            }
        }
        // 播过的 id 只保留还在领域层活着的
        const keep: number[] = [];
        for (let i = 0; i < this.played.length; i++) {
            if (now.indexOf(this.played[i]) >= 0) keep.push(this.played[i]);
        }
        this.played = keep;

        this.tick(dt);
    }

    private animate (it: Item, dt: number, loop: boolean): boolean {
        it.t += dt;
        const n = it.frames.length;
        let idx = Math.floor(it.t * it.fps);
        if (loop) {
            idx = idx % n;
        } else if (idx >= n) {
            return false;
        }
        const sf = Res.frame(it.frames[idx]);
        if (sf) it.sprite.spriteFrame = sf;
        return true;
    }

    /** 一次性贴图特效：播完回收。 */
    private playOnce (f: SkillFx): void {
        const it = this.acquire(f.skin);
        if (!it) return;
        it.node.setPosition(f.x, f.y, 0);
        const s = (f.radius * 2 * 1.1) / it.size;
        it.node.setScale(s, s, 1);
        this.active.push(it);
    }

    private tick (dt: number): void {
        const list = this.active;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const it = list[i];
            if (!this.animate(it, dt, false)) {
                this.release(it);
                continue;
            }
            list[w++] = it;
        }
        list.length = w;
    }

    // ───────── Graphics 形状 ─────────

    /** 坠羽预警圈：外圈描边 + 随倒计时填充的内圈。 */
    private telegraph (g: Graphics, f: SkillFx): void {
        const p = f.maxLife > 0 ? 1 - Math.max(0, f.life) / f.maxLife : 1;
        g.strokeColor = new Color(255, 90, 90, 220);
        g.lineWidth = 4;
        g.circle(f.x, f.y, f.radius);
        g.stroke();
        g.fillColor = new Color(255, 90, 90, Math.round(40 + 70 * p));
        g.circle(f.x, f.y, f.radius * p);
        g.fill();
    }

    private zoneRing (g: Graphics, f: SkillFx, color: number, alpha: number): void {
        g.strokeColor = new Color((color >> 16) & 255, (color >> 8) & 255, color & 255, alpha);
        g.lineWidth = 3;
        g.circle(f.x, f.y, f.radius);
        g.stroke();
    }

    /** 光束 / 冲刺风痕：一段带圆头的粗线，按 life 淡出。 */
    private beam (g: Graphics, f: SkillFx): void {
        const a = f.maxLife > 0 ? Math.max(0, f.life / f.maxLife) : 1;
        const ex = f.x + Math.cos(f.angle) * f.length;
        const ey = f.y + Math.sin(f.angle) * f.length;
        g.strokeColor = new Color(160, 240, 255, Math.round(220 * a));
        g.lineWidth = Math.max(6, f.radius * 2 * (0.5 + 0.5 * a));
        g.moveTo(f.x, f.y);
        g.lineTo(ex, ey);
        g.stroke();
    }

    /** 冲击环（凝潮 / 潮涌）：半径从 30% 扩到 100%，边扩边淡。 */
    private ring (g: Graphics, f: SkillFx): void {
        const p = f.maxLife > 0 ? 1 - Math.max(0, f.life) / f.maxLife : 1;
        const r = f.radius * (0.3 + 0.7 * p);
        g.strokeColor = new Color(190, 245, 255, Math.round(230 * (1 - p)));
        g.lineWidth = 6;
        g.circle(f.x, f.y, r);
        g.stroke();
    }

    stats (): { items: number; once: number; pooled: number } {
        let pooled = 0;
        this.pools.forEach((p) => { pooled += p.length; });
        return { items: this.items.size, once: this.active.length, pooled };
    }

    destroy (): void {
        this.items.clear();
        this.node.destroy();
    }
}
