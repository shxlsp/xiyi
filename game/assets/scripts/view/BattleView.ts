// 战场表现（工作流 B10）：底图 + 实体层 + 特效层 + 飘字层，按 alpha 插值同步领域状态。
//
// 表现层只读领域状态 + 订阅事件（方案 3.4 R4），不改领域数据。
import { Node } from 'cc';
import { ObjectPool } from '../core/ObjectPool';
import { Res } from '../core/Res';
import { Entity } from '../domain/battle/Entity';
import { World } from '../domain/battle/World';
import { DamageDealtEvent, EntityDiedEvent } from '../domain/battle/Events';
import { EntityView } from './EntityView';
import { FxLayer } from './FxLayer';
import { SkillFxLayer } from './SkillFxLayer';
import { TelegraphLayer } from './TelegraphLayer';
import { FloatTextLayer, FLOAT_COLORS } from './FloatTextLayer';
import { VIEW_SKINS } from './ViewAssets';

interface SortEntry {
    node: Node;
    y: number;
}

export class BattleView {
    readonly root: Node;
    private entityLayer: Node;
    private fx: FxLayer;
    private skillFx: SkillFxLayer;
    private telegraphs: TelegraphLayer;
    /** 屏幕震动剩余时间与幅度（Boss 阶段转换 / 咆哮） */
    private shakeT = 0;
    private shakeAmp = 0;
    private floats: FloatTextLayer;
    private views = new Map<number, EntityView>();
    private pools = new Map<string, ObjectPool<EntityView>>();
    private seen = new Set<number>();
    private sortBuf: SortEntry[] = [];
    private sortPool: SortEntry[] = [];
    private unsubs: (() => void)[] = [];

    constructor (parent: Node, world: World) {
        this.root = new Node('battle');
        parent.addChild(this.root);

        // 底图：战场中心 = 画布中心
        const bgSkin = world.run.bg;
        const bgAsset = Res.assetBySkin(bgSkin);
        const bgName = bgAsset ? Res.firstFrameName(bgAsset) : null;
        if (!bgName) throw new Error(`底图缺失: ${bgSkin}`);
        Res.sprite(bgName, this.root, 0, 0, 1);

        // 预警画在实体层下面：红圈不能盖住角色
        this.telegraphs = new TelegraphLayer(this.root);
        this.entityLayer = new Node('entities');
        this.root.addChild(this.entityLayer);
        this.fx = new FxLayer(this.root);
        this.skillFx = new SkillFxLayer(this.root);
        this.floats = new FloatTextLayer(this.root);

        this.subscribe(world);
    }

    private subscribe (world: World): void {
        this.unsubs.push(world.events.on('DamageDealt', (ev: DamageDealtEvent) => {
            if (ev.dstKind === 'enemy') {
                this.fx.play(VIEW_SKINS.fxHit, ev.x, ev.y, 0.35);
                const color = ev.crit ? FLOAT_COLORS.crit : (ev.back ? FLOAT_COLORS.back : (ev.exposed ? FLOAT_COLORS.exposed : FLOAT_COLORS.normal));
                this.floats.show(String(ev.amount), ev.x, ev.y + 40, color, ev.crit ? 26 : 20);
            } else if (ev.dstKind === 'player') {
                this.floats.show(`-${ev.amount}`, ev.x, ev.y + 60, FLOAT_COLORS.hurt, 24);
            }
        }));
        this.unsubs.push(world.events.on('EntityDied', (ev: EntityDiedEvent) => {
            if (ev.kind === 'enemy') this.fx.play(VIEW_SKINS.fxDeath, ev.x, ev.y + 20, 0.5);
        }));
        this.unsubs.push(world.events.on('PlayerHealed', (ev: any) => {
            this.floats.show('+' + ev.amount, ev.x, ev.y + 70, FLOAT_COLORS.levelUp, 24);
            this.fx.play(VIEW_SKINS.fxHeal, ev.x, ev.y + 30, 0.6);
        }));
        this.unsubs.push(world.events.on('EliteSpawned', (ev: any) => {
            this.floats.show(ev.name + ' 出现', 0, 240, FLOAT_COLORS.crit, 30, 1.6, 20);
        }));
        this.unsubs.push(world.events.on('BossSpawned', (ev: any) => {
            this.floats.show('潮主 · ' + ev.name, 0, 260, FLOAT_COLORS.crit, 34, 2.2, 20);
            this.shake(0.5, 8);
        }));
        this.unsubs.push(world.events.on('BossPhase', (ev: any) => {
            this.floats.show('阶段 ' + (ev.phase + 1), ev.x, ev.y + 120, FLOAT_COLORS.crit, 32, 1.4, 30);
            this.shake(0.6, 12);
        }));
        this.unsubs.push(world.events.on('LevelUp', () => {
            const p = world.player;
            if (!p) return;
            this.fx.play(VIEW_SKINS.fxLevelUp, p.x, p.y + 40, 0.9);
            this.floats.show('升级！', p.x, p.y + 90, FLOAT_COLORS.levelUp, 30, 1.0, 60);
        }));
    }

    private acquire (e: Entity): EntityView {
        let pool = this.pools.get(e.skin);
        if (!pool) {
            pool = new ObjectPool<EntityView>(
                () => new EntityView(e.skin, this.entityLayer),
                (v) => v.hide(),
            );
            this.pools.set(e.skin, pool);
        }
        const v = pool.acquire();
        if (e.kind === 'enemy') {
            // 潮主用顶部大血条，不重复画头顶小血条
            if (!v.barReady && e.tier !== 'boss') v.addHpBar(e.radius * 2);
            v.setScale(e.viewScale);
        }
        return v;
    }

    /**
     * 每帧同步：位置按 alpha 插值，动作按 actionTime 切帧，消失的实体回收。
     */
    sync (world: World, alpha: number, dt: number): void {
        const list = world.entities;
        this.seen.clear();

        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            let v = this.views.get(e.id);
            if (!v) {
                v = this.acquire(e);
                this.views.set(e.id, v);
            }
            v.setPosition(e.px + (e.x - e.px) * alpha, e.py + (e.y - e.py) * alpha);
            v.setFlip(e.flip);
            v.apply(e.action, e.actionTime);
            if (e.kind === 'enemy') v.setHp(e.hp / e.maxHp);
            this.seen.add(e.id);
        }

        // 回收本帧没出现的（领域层已经 sweep 掉）
        const gone: number[] = [];
        this.views.forEach((_v, id) => {
            if (!this.seen.has(id)) gone.push(id);
        });
        for (let i = 0; i < gone.length; i++) {
            const id = gone[i];
            const v = this.views.get(id);
            this.views.delete(id);
            if (!v) continue;
            const pool = this.pools.get(v.skin);
            if (pool) pool.release(v);
        }

        this.sortByY();
        this.telegraphs.sync(world, dt);
        this.fx.tick(dt);
        // 技能特效：环绕物 / 召唤物跟着玩家的插值偏移走，避免 30Hz 步进抖动
        const p = world.player;
        const offX = p ? (p.px - p.x) * (1 - alpha) : 0;
        const offY = p ? (p.py - p.y) * (1 - alpha) : 0;
        this.skillFx.sync(world, offX, offY, dt);
        this.floats.tick(dt);

        // 屏幕震动：整层一起抖（底图 + 实体 + 特效）
        if (this.shakeT > 0) {
            this.shakeT -= dt;
            const a = this.shakeAmp * Math.max(0, this.shakeT) * 4;
            this.root.setPosition(Math.sin(this.shakeT * 71) * a, Math.cos(this.shakeT * 53) * a, 0);
            if (this.shakeT <= 0) this.root.setPosition(0, 0, 0);
        }
    }

    /** 震屏（秒 / 幅度 px）。 */
    shake (sec: number, amp: number): void {
        this.shakeT = sec;
        this.shakeAmp = amp;
    }

    /** y 排序：高的画在后面（靠后 = 先画），避免前后遮挡错乱。 */
    private sortByY (): void {
        const children = this.entityLayer.children;
        const n = children.length;
        const arr = this.sortBuf;
        arr.length = 0;
        for (let i = 0; i < n; i++) {
            let entry = this.sortPool[i];
            if (!entry) {
                entry = { node: children[i], y: 0 };
                this.sortPool[i] = entry;
            }
            entry.node = children[i];
            entry.y = children[i].position.y;
            arr.push(entry);
        }
        arr.sort((a, b) => b.y - a.y);
        for (let i = 0; i < arr.length; i++) {
            if (arr[i].node.getSiblingIndex() !== i) arr[i].node.setSiblingIndex(i);
        }
    }

    /** 统计（调试 / 验收用）。 */
    stats (): { views: number; pooled: number; fx: number; floats: number; skillFx: number; telegraphs: number } {
        let pooled = 0;
        this.pools.forEach((p) => { pooled += p.stats().free; });
        return {
            views: this.views.size,
            pooled,
            fx: this.fx.node.children.length,
            floats: this.floats.node.children.length,
            skillFx: this.skillFx.stats().items,
            telegraphs: 0,
        };
    }

    destroy (): void {
        for (let i = 0; i < this.unsubs.length; i++) this.unsubs[i]();
        this.unsubs.length = 0;
        this.views.clear();
        this.root.destroy();
    }
}
