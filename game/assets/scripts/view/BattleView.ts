// 战场表现（工作流 B10）：底图 + 实体层 + 特效层 + 飘字层，按 alpha 插值同步领域状态。
//
// 第二包大世界：世界 2250×2400（run.arena），底图/低洼遮罩 750×800 镜像平铺 3×3，
// 相机平滑跟随玩家并钳制在世界内（不露黑边）；HUD 在 hudLayer，不受相机影响。
// 坐标系不变：实体仍是世界坐标（原点=世界中心），相机只移动 root 节点到 -cam。
// 表现层只读领域状态 + 订阅事件（方案 3.4 R4），不改领域数据。
import { Color, Node, Sprite, UITransform, Vec2 } from 'cc';
import { audio } from '../core/AudioService';
import { ObjectPool } from '../core/ObjectPool';
import { Res } from '../core/Res';
import { CoreRow, DropRow, EnemyRow } from '../data/tables';
import { Entity } from '../domain/battle/Entity';
import { World } from '../domain/battle/World';
import { DamageDealtEvent, EntityDiedEvent } from '../domain/battle/Events';
import { EntityView } from './EntityView';
import { FxLayer } from './FxLayer';
import { SkillFxLayer } from './SkillFxLayer';
import { TelegraphLayer } from './TelegraphLayer';
import { FloatTextLayer, FLOAT_COLORS } from './FloatTextLayer';
import { Screen } from './Screen';
import { VIEW_SKINS } from './ViewAssets';

interface SortEntry {
    node: Node;
    y: number;
}

/** 篝火火苗粒子（第三包：篝火图 + 火苗动效，禁止缩放脉动） */
interface FlameParticle {
    node: Node;
    sp: Sprite;
    fire: number;
    life: number;
    maxLife: number;
    vx: number;
    vy: number;
    size: number;
}

/** 召雾雾团（第三包：相机相对漂移的柔光团，替代全场水面+飘字） */
interface FogPuff {
    node: Node;
    sp: Sprite;
    /** 相机相对偏移（世界单位）与漂移速度 */
    ox: number;
    oy: number;
    vx: number;
    scale: number;
    phase: number;
}

export class BattleView {
    readonly root: Node;
    private entityLayer: Node;
    private fx: FxLayer;
    private skillFx: SkillFxLayer;
    private telegraphs: TelegraphLayer;
    /** 水面层：低洼遮罩平铺（涨潮注水）+ 掀潮全场水面平铺 */
    private waterMasks: Sprite[] = [];
    private waterTiles: Sprite[] = [];
    /** 篝火表现（与 world.campfires 一一对应；out=已切熄灭帧） */
    private fireNodes: { glow: Sprite; body: Sprite; node: Node; out: boolean; spawnAcc: number }[] = [];
    /** 火苗粒子池（全局共用，按 fire 下标归属） */
    private flames: FlameParticle[] = [];
    private flameLayer: Node | null = null;
    /** 召雾雾层：剩余时长与总时长（淡入淡出包络） */
    private fogPuffs: FogPuff[] = [];
    private fogT = 0;
    private fogDur = 0;
    /** 受击闪白：实体 id → 剩余闪白时间 */
    private flashT = new Map<number, number>();
    /** 受击动画（第八包）：实体 id → {剩余/总时长、视觉击退方向、强度} */
    private hitAnim = new Map<number, { t: number; dur: number; dx: number; dy: number; strength: number }>();
    /** 相机缩放（第三包 core.world.cameraZoom；第四包设置 cameraZoom 覆盖，Game 开局注入） */
    private zoom = 1;
    /** 震屏幅度倍率（第四包设置 shakeLevel 折算，0=关） */
    private shakeScale = 1;
    /** 命中停顿回调（Game 注入：表现层时间缩放，不动 domain 步长） */
    onHitstop: ((sec: number) => void) | null = null;
    /** 骨墙表现池 */
    private wallPool: { node: Node; sp: Sprite }[] = [];
    /** 相机中心（世界坐标） */
    private camX = 0;
    private camY = 0;
    private camInit = false;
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
    private time = 0;

    constructor (parent: Node, world: World, opts?: { cameraZoom?: number; shakeScale?: number }) {
        this.root = new Node('battle');
        parent.addChild(this.root);
        const wcfg = world.cfg.get<CoreRow>('core', 'core').world;
        // view 侧 zoom 读取点：设置值优先于配置值。
        // ⚠️ domain 侧刷怪环/回收（World.offscreenPosition、EnemySystem.recycle）仍读配置
        //    cameraZoom，需父 agent 同步把设置 zoom 传进 domain，否则缩放偏离 1.4 时刷怪环与可见范围不一致。
        this.zoom = opts && opts.cameraZoom && opts.cameraZoom > 0
            ? opts.cameraZoom
            : (wcfg.cameraZoom > 0 ? wcfg.cameraZoom : 1);
        if (opts && typeof opts.shakeScale === 'number') this.shakeScale = opts.shakeScale;

        // 底图 + 低洼遮罩：镜像平铺（与 TideSystem.tileBasins 同变换，水域与画面一致）
        const bgSkin = world.run.bg;
        const bgAsset = Res.assetBySkin(bgSkin);
        const bgName = bgAsset ? Res.firstFrameName(bgAsset) : null;
        if (!bgName) throw new Error(`底图缺失: ${bgSkin}`);
        const maskSkin = 'mask:' + bgSkin.split(':')[1];
        const maskAsset = Res.assetBySkin(maskSkin);
        const maskName = maskAsset ? Res.firstFrameName(maskAsset) : null;
        const hx = Math.floor(wcfg.tilesX / 2);
        const hy = Math.floor(wcfg.tilesY / 2);
        for (let i = -hx; i <= hx; i++) {
            for (let j = -hy; j <= hy; j++) {
                const sx = Math.abs(i) % 2 === 1 ? -1 : 1;
                const sy = Math.abs(j) % 2 === 1 ? -1 : 1;
                const bg = Res.sprite(bgName, this.root, i * wcfg.tileW, j * wcfg.tileH, 1);
                if (bg) bg.setScale(sx, sy, 1);
                if (maskName) {
                    const node = Res.sprite(maskName, this.root, i * wcfg.tileW, j * wcfg.tileH, 1);
                    if (node) {
                        node.setScale(sx, sy, 1);
                        const sp = node.getComponent(Sprite) as Sprite;
                        sp.color = new Color(70, 150, 220, 0);
                        this.waterMasks.push(sp);
                    }
                }
            }
        }

        // 掀潮全场水面：512 贴图镜像平铺盖满世界
        const waterAsset = Res.assetBySkin(world.run.water);
        const waterName = waterAsset ? Res.firstFrameName(waterAsset) : null;
        if (waterName) {
            const halfW = (world.arena.maxX - world.arena.minX) / 2;
            const halfH = (world.arena.maxY - world.arena.minY) / 2;
            for (let x = -halfW + 256; x < halfW + 256; x += 512) {
                for (let y = -halfH + 256; y < halfH + 256; y += 512) {
                    const node = Res.sprite(waterName, this.root, x, y, 1);
                    if (!node) continue;
                    const ix = Math.round((x + halfW - 256) / 512);
                    const iy = Math.round((y + halfH - 256) / 512);
                    node.setScale(ix % 2 === 1 ? -1 : 1, iy % 2 === 1 ? -1 : 1, 1);
                    const sp = node.getComponent(Sprite) as Sprite;
                    sp.color = new Color(255, 255, 255, 0);
                    this.waterTiles.push(sp);
                }
            }
        }

        // 篝火休息点（正式资产 prop:gouhuo 底图 + 火苗粒子动效；预算耗尽切熄灭帧，CD 复燃切回）
        const fireLayer = new Node('campfires');
        this.root.addChild(fireLayer);
        this.flameLayer = new Node('flames');
        this.root.addChild(this.flameLayer);
        const fireAsset = Res.assetBySkin(VIEW_SKINS.propCampfire);
        const fireName = fireAsset ? Res.firstFrameName(fireAsset) : null;
        const glowAsset = Res.assetBySkin(VIEW_SKINS.fxHeal);
        const glowName = glowAsset ? Res.firstFrameName(glowAsset) : null;
        for (let i = 0; i < world.campfires.length; i++) {
            const f = world.campfires[i];
            const node = new Node('campfire');
            node.setPosition(f.x, f.y, 0);
            fireLayer.addChild(node);
            let body: Sprite | null = null;
            if (fireName) {
                const b = Res.sprite(fireName, node, 0, 0, 1.5);
                if (b) body = b.getComponent(Sprite) as Sprite;
            }
            let glow: Sprite | null = null;
            if (glowName) {
                const g = Res.sprite(glowName, node, 0, 30, 1.7);
                if (g) {
                    glow = g.getComponent(Sprite) as Sprite;
                    glow.color = new Color(255, 150, 60, 160);
                }
            }
            if (glow && body) this.fireNodes.push({ glow, body, node, out: false, spawnAcc: 0 });
        }

        // 障碍物变体（第四包）：沉船残骸/珊瑚礁，domain 散布+碰撞，view 按 skin 渲染
        const obstacleLayer = new Node('obstacles');
        this.root.addChild(obstacleLayer);
        for (let i = 0; i < world.obstacles.length; i++) {
            const o = world.obstacles[i];
            const asset = Res.assetBySkin(o.skin);
            const frame = asset ? Res.firstFrameName(asset) : null;
            if (!frame) continue;
            const node = Res.sprite(frame, obstacleLayer, o.x, o.y, (o.radius * 2) / 96 * 1.15);
            if (node) node.setPosition(o.x, o.y, 0);
        }

        // 召雾雾层：柔光团池（fx:zhiliao 光晕染雾白，相机相对漂移；平时全透明）
        if (glowName) {
            const fogLayer = new Node('fog');
            this.root.addChild(fogLayer);
            let seed = 987654321;
            const rand = (): number => {
                seed = (seed * 1664525 + 1013904223) >>> 0;
                return seed / 4294967296;
            };
            for (let i = 0; i < 14; i++) {
                const node = Res.sprite(glowName, fogLayer, 0, -99999, 6);
                if (!node) continue;
                const sp = node.getComponent(Sprite) as Sprite;
                sp.color = new Color(215, 230, 240, 0);
                this.fogPuffs.push({
                    node, sp,
                    ox: (rand() - 0.5) * 900,
                    oy: (rand() - 0.5) * 1300,
                    vx: 14 + rand() * 22,
                    scale: 4.5 + rand() * 3.5,
                    phase: rand() * Math.PI * 2,
                });
            }
        }

        // 预警画在实体层下面：红圈不能盖住角色
        this.telegraphs = new TelegraphLayer(this.root);
        this.entityLayer = new Node('entities');
        this.root.addChild(this.entityLayer);
        this.scatterDeco(world);
        this.fx = new FxLayer(this.root);
        this.skillFx = new SkillFxLayer(this.root);
        this.floats = new FloatTextLayer(this.root);

        this.subscribe(world);
    }

    /** 装饰散布：本层 deco 资产确定性伪随机撒满大世界（纯表现，无碰撞）。 */
    private scatterDeco (world: World): void {
        const prefix = world.run.bg.split(':')[1] + '_';
        const assets = Res.tier('deco').filter((a) => a.id.indexOf(prefix) === 0);
        if (assets.length === 0) return;
        // 确定性 LCG（同层每次进场布局一致，不用 Math.random）
        let seed = world.run.index * 2654435761 >>> 0;
        const rand = (): number => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 4294967296;
        };
        const a = world.arena;
        let placed = 0;
        for (let tries = 0; tries < 300 && placed < 44; tries++) {
            const x = a.minX + 90 + rand() * (a.maxX - a.minX - 180);
            const y = a.minY + 90 + rand() * (a.maxY - a.minY - 180);
            if (x * x + y * y < 280 * 280) continue; // 出生点留空
            let nearFire = false;
            for (let i = 0; i < world.campfires.length; i++) {
                const dx = x - world.campfires[i].x;
                const dy = y - world.campfires[i].y;
                if (dx * dx + dy * dy < 170 * 170) nearFire = true;
            }
            if (nearFire) continue;
            const asset = assets[Math.floor(rand() * assets.length) % assets.length];
            const name = Res.firstFrameName(asset);
            if (!name) continue;
            const node = Res.sprite(name, this.entityLayer, x, y, 0.8 + rand() * 0.5);
            if (!node) continue;
            if (rand() < 0.5) node.setScale(-node.scale.x, node.scale.y, 1);
            placed++;
        }
    }

    private subscribe (world: World): void {
        const fb = world.cfg.get<CoreRow>('core', 'core').feedback;
        this.unsubs.push(world.events.on('DamageDealt', (ev: DamageDealtEvent) => {
            // 受击闪白（第三包打击反馈）：敌人与玩家都闪，时长进配置
            if (ev.amount > 0) this.flashT.set(ev.dstId, fb.flashSec);
            if (ev.dstKind === 'enemy') {
                // 第八包：按技能来源分类组合受击音效；暴击更响
                audio.playHit(ev.source || '', ev.crit ? 1.5 : 1);
                // 受击动画：方向取玩家→敌人，精英/潮主更强（查实体层级）
                if (ev.amount > 0) {
                    const tierMult = ev.dstTier === 'boss' ? fb.hitBossMult
                        : (ev.dstTier === 'elite' ? fb.hitEliteMult : 1);
                    const pl = world.player;
                    let dx = pl ? ev.x - pl.x : 1;
                    let dy = pl ? ev.y - pl.y : 0;
                    const dl = Math.sqrt(dx * dx + dy * dy) || 1;
                    dx /= dl; dy /= dl;
                    this.hitAnim.set(ev.dstId, {
                        t: fb.hitAnimSec, dur: fb.hitAnimSec, dx, dy,
                        strength: tierMult * (ev.crit ? 1.4 : 1),
                    });
                }
                this.fx.play(VIEW_SKINS.fxHit, ev.x, ev.y, 0.35);
                const color = ev.crit ? FLOAT_COLORS.crit : (ev.back ? FLOAT_COLORS.back : (ev.exposed ? FLOAT_COLORS.exposed : FLOAT_COLORS.normal));
                this.floats.show(String(ev.amount), ev.x, ev.y + 40, color, ev.crit ? 26 : 20);
            } else if (ev.dstKind === 'player') {
                audio.play('playerHurt');
                this.shake(0.18, fb.shakePlayerHurt);
                this.floats.show(`-${ev.amount}`, ev.x, ev.y + 60, FLOAT_COLORS.hurt, 24);
            }
        }));
        this.unsubs.push(world.events.on('EntityDied', (ev: EntityDiedEvent) => {
            if (ev.kind === 'enemy') {
                this.fx.play(VIEW_SKINS.fxDeath, ev.x, ev.y + 20, 0.5);
                const row = world.cfg.find<EnemyRow>('enemy', ev.refId);
                const tier = row ? row.tier : 'minion';
                if (tier === 'boss') {
                    audio.play('bossKill');
                    if (this.onHitstop) this.onHitstop(fb.hitstopBossSec);
                    this.shake(0.35, fb.shakeBoss);
                } else if (tier === 'elite') {
                    audio.play('eliteKill');
                    if (this.onHitstop) this.onHitstop(fb.hitstopSec);
                } else {
                    audio.play('kill');
                }
            }
        }));
        this.unsubs.push(world.events.on('PickupCollected', (ev: any) => {
            if (ev.kind === 'xp') audio.play('pickupXp');
            else if (ev.kind === 'heal') audio.play('pickupHeal');
        }));
        this.unsubs.push(world.events.on('CampfireOut', (ev: any) => {
            audio.play('campfireOut');
            this.floats.show('篝火熄灭', ev.x, ev.y + 70, FLOAT_COLORS.normal, 22, 1.2, 24);
        }));
        this.unsubs.push(world.events.on('CampfireRelight', (ev: any) => {
            audio.play('campfireRelight');
            this.floats.show('篝火复燃', ev.x, ev.y + 70, FLOAT_COLORS.levelUp, 22, 1.2, 24);
        }));
        this.unsubs.push(world.events.on('PlayerHealed', (ev: any) => {
            if (ev.source === 'campfire') audio.play('campfireHeal');
            this.floats.show('+' + ev.amount, ev.x, ev.y + 70, FLOAT_COLORS.levelUp, 24);
            this.fx.play(VIEW_SKINS.fxHeal, ev.x, ev.y + 30, 0.6);
        }));
        // 全屏播报类飘字跟相机走（大世界里世界原点不在屏幕上）
        this.unsubs.push(world.events.on('EliteSpawned', (ev: any) => {
            audio.play('bossWarn');
            this.floats.show(ev.name + ' 出现', this.camX, this.camY + 240, FLOAT_COLORS.crit, 30, 1.6, 20);
        }));
        this.unsubs.push(world.events.on('BossSpawned', (ev: any) => {
            audio.play('bossWarn');
            this.floats.show('潮主 · ' + ev.name, this.camX, this.camY + 260, FLOAT_COLORS.crit, 34, 2.2, 20);
            this.shake(0.5, fb.shakeBoss);
        }));
        this.unsubs.push(world.events.on('BossPhase', (ev: any) => {
            audio.play('bossPhase');
            this.floats.show('阶段 ' + (ev.phase + 1), ev.x, ev.y + 120, FLOAT_COLORS.crit, 32, 1.4, 30);
            this.shake(0.6, fb.shakeBoss * 1.4);
        }));
        this.unsubs.push(world.events.on('TideWarn', (ev: any) => {
            audio.play('tideWarn');
            const name = ev.to === 'high' ? '涨潮将至' : (ev.to === 'low' ? '退潮将至' : '潮位变化');
            this.floats.show(name, this.camX, this.camY + 300, FLOAT_COLORS.exposed, 28, 1.2, 20);
        }));
        this.unsubs.push(world.events.on('TideChanged', (ev: any) => {
            audio.play('tideChange');
            if (ev.forced) {
                this.floats.show(ev.fullField ? '掀潮！' : '召雾！', this.camX, this.camY + 320, FLOAT_COLORS.crit, 36, 1.6, 20);
                this.shake(0.4, fb.shakeBoss * 0.7);
                // 召雾（非全场水域的强制改潮位）：雾层淡入，持续约 12s 后淡出
                if (!ev.fullField) {
                    this.fogDur = 12;
                    this.fogT = this.fogDur;
                }
            }
        }));
        this.unsubs.push(world.events.on('WingFlap', (ev: any) => {
            audio.play('wingFlap');
            this.floats.show('振羽', ev.x, ev.y + 80, FLOAT_COLORS.levelUp, 22, 0.7, 40);
        }));
        this.unsubs.push(world.events.on('BoneWall', () => {
            audio.play('bossWarn');
            this.floats.show('骨墙', this.camX, this.camY + 200, FLOAT_COLORS.normal, 26, 1.0, 20);
        }));
        this.unsubs.push(world.events.on('LevelUp', () => {
            audio.play('levelUp');
            const p = world.player;
            if (!p) return;
            this.fx.play(VIEW_SKINS.fxLevelUp, p.x, p.y + 40, 0.9);
            this.floats.show('升级！', p.x, p.y + 90, FLOAT_COLORS.levelUp, 30, 1.0, 60);
        }));
    }

    private acquire (world: World, e: Entity): EntityView {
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
        } else if (e.kind === 'pickup') {
            const dr = world.cfg.find<DropRow>('drop', e.refId);
            v.setScale(dr ? dr.scale : 1);
        }
        return v;
    }

    /**
     * 每帧同步：相机跟随 + 位置插值 + 屏幕外剔除 + 消失实体回收。
     */
    sync (world: World, alpha: number, dt: number): void {
        this.time += dt;
        const p = world.player;
        const vis = Screen.visible();
        // 第三包相机缩放：可见世界范围 = 屏幕 / zoom，实体相对变大
        const halfW = vis.w / 2 / this.zoom;
        const halfH = vis.h / 2 / this.zoom;

        // 相机：平滑跟随玩家插值位置，钳制在世界内不露黑边
        if (p) {
            const tx = p.px + (p.x - p.px) * alpha;
            const ty = p.py + (p.y - p.py) * alpha;
            if (!this.camInit) {
                this.camX = tx;
                this.camY = ty;
                this.camInit = true;
            } else {
                const smooth = world.cfg.get<CoreRow>('core', 'core').world.cameraSmooth;
                const k = 1 - Math.exp(-dt * smooth);
                this.camX += (tx - this.camX) * k;
                this.camY += (ty - this.camY) * k;
            }
            const a = world.arena;
            this.camX = a.maxX - a.minX <= halfW * 2 ? 0
                : Math.max(a.minX + halfW, Math.min(a.maxX - halfW, this.camX));
            this.camY = a.maxY - a.minY <= halfH * 2 ? 0
                : Math.max(a.minY + halfH, Math.min(a.maxY - halfH, this.camY));
        }

        const list = world.entities;
        const fbCfg = world.cfg.get<CoreRow>('core', 'core').feedback;
        this.seen.clear();
        const cullX = halfW + 240;
        const cullY = halfH + 240;

        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            let v = this.views.get(e.id);
            if (!v) {
                v = this.acquire(world, e);
                this.views.set(e.id, v);
            }
            this.seen.add(e.id);
            const ix = e.px + (e.x - e.px) * alpha;
            const iy = e.py + (e.y - e.py) * alpha;
            // 屏幕外实体不渲染（移到屏幕外隐藏，池化约束不变）
            if (Math.abs(ix - this.camX) > cullX || Math.abs(iy - this.camY) > cullY) {
                v.node.setPosition(0, -99999, 0);
                continue;
            }
            // 第八包受击动画：视觉击退偏移（衰减），不改 domain 位置
            const hit = this.hitAnim.get(e.id);
            let hitK = 0;
            if (hit) {
                hit.t -= dt;
                if (hit.t <= 0) this.hitAnim.delete(e.id);
                else hitK = hit.t / hit.dur;
            }
            if (hit && hitK > 0) {
                const knock = fbCfg.hitKnockPx * hit.strength * hitK;
                v.setPosition(ix + hit.dx * knock, iy + hit.dy * knock);
            } else {
                v.setPosition(ix, iy);
            }
            v.setFlip(e.flip);
            v.apply(e.action, e.actionTime);
            if (e.kind === 'enemy') v.setHp(e.hp / e.maxHp);
            if (e.kind === 'pickup' && e.refId === 'feather') {
                v.node.angle = (this.time * 160) % 360;
            }
            // 染色优先级：受击闪白 > 无敌闪烁 > 霜印 > 减速 > 层级可读性（潮孽暖橙 / 潮主淡红）
            const flash = this.flashT.get(e.id) || 0;
            if (hit && hitK > 0) {
                // 透明度闪烁（降到 hitAlpha 再恢复，两段闪）+ 暖白闪 + 挤压抖动
                if (flash > 0) this.flashT.set(e.id, flash - dt);
                const blink = Math.floor((1 - hitK) * 4) % 2 === 0 ? 1 : 0.55;
                const alpha = Math.round(255 * (1 - (1 - fbCfg.hitAlpha) * hitK * blink));
                v.setTint(new Color(255, 246, 220, alpha));
                const sq = fbCfg.hitSquash * hit.strength * hitK;
                v.setHitTransform(1 + sq, 1 - sq * 0.8,
                    7 * hit.strength * hitK * Math.sin(hitK * 22));
            } else if (flash > 0) {
                this.flashT.set(e.id, flash - dt);
                v.setTint(new Color(255, 246, 220, 255));
                v.setPop(1.14);
            } else if (e.invulnT > 0) {
                v.setHitTransform(1, 1, 0);
                const blink = Math.floor(world.time * 10) % 2 === 0;
                v.setTint(blink ? new Color(255, 220, 120, 200) : new Color(255, 255, 255, 140));
            } else if (e.kind === 'enemy' && e.frostStacks > 0) {
                v.setHitTransform(1, 1, 0);
                v.setTint(new Color(160, 215, 255, 255));
            } else if (e.kind === 'enemy' && e.slowPct > 0) {
                v.setHitTransform(1, 1, 0);
                v.setTint(new Color(200, 235, 255, 255));
            } else if (e.kind === 'enemy' && e.tier === 'elite') {
                v.setHitTransform(1, 1, 0);
                v.setTint(new Color(255, 214, 170, 255));
            } else if (e.kind === 'enemy' && e.tier === 'boss') {
                v.setHitTransform(1, 1, 0);
                v.setTint(new Color(255, 190, 190, 255));
            } else {
                v.setHitTransform(1, 1, 0);
                v.setTint(null);
            }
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

        // 水面随水位涨落（waterLevel 0~1，3s 平滑）
        const wl = world.tide.waterLevel;
        const maskA = Math.round(150 * wl);
        for (let i = 0; i < this.waterMasks.length; i++) {
            this.waterMasks[i].color = new Color(70, 150, 220, maskA);
        }
        const fullA = world.tide.fullField ? Math.round(140 * wl) : 0;
        for (let i = 0; i < this.waterTiles.length; i++) {
            this.waterTiles[i].color = new Color(255, 255, 255, fullA);
        }

        // 篝火（第三包）：底图静止 + 火苗粒子动效（禁止缩放脉动）；
        // 火苗密度/光晕强度 ∝ 剩余预算，涨潮火势变小，熄灭切灰烬帧、复燃切回
        const highTide = world.tide.state === 'high';
        for (let i = 0; i < this.fireNodes.length && i < world.campfires.length; i++) {
            const f = world.campfires[i];
            const item = this.fireNodes[i];
            const ratio = f.maxBudget > 0 ? f.budget / f.maxBudget : 0;
            const burning = f.state === 'burning' && ratio > 0;
            if (!burning && !item.out) {
                item.out = true;
                const outAsset = Res.assetBySkin(VIEW_SKINS.propCampfireOut);
                const outName = outAsset ? Res.firstFrameName(outAsset) : null;
                const sf = outName ? Res.frame(outName) : null;
                if (sf) item.body.spriteFrame = sf;
            } else if (burning && item.out) {
                item.out = false;
                const asset = Res.assetBySkin(VIEW_SKINS.propCampfire);
                const name = asset ? Res.firstFrameName(asset) : null;
                const sf = name ? Res.frame(name) : null;
                if (sf) item.body.spriteFrame = sf;
            }
            if (!burning) {
                item.glow.color = new Color(90, 90, 90, 0);
                item.spawnAcc = 0;
            } else {
                const strength = (0.25 + 0.75 * ratio) * (highTide ? 0.6 : 1);
                item.glow.color = new Color(255, 150, 60, Math.round(190 * strength));
                // 火苗粒子出生率随预算：满预算约 26 颗/秒，将耗尽约 7 颗/秒（暗淡可见）
                item.spawnAcc += dt * (7 + 19 * ratio) * (highTide ? 0.6 : 1);
                while (item.spawnAcc >= 1) {
                    item.spawnAcc -= 1;
                    this.spawnFlame(i, f.x, f.y, strength);
                }
            }
        }
        this.tickFlames(dt);
        this.tickFog(dt);

        this.syncWalls(world);
        this.sortByY();
        this.telegraphs.sync(world, dt);
        this.fx.tick(dt);
        // 技能特效：环绕物 / 召唤物跟着玩家的插值偏移走，避免 30Hz 步进抖动
        const offX = p ? (p.px - p.x) * (1 - alpha) : 0;
        const offY = p ? (p.py - p.y) * (1 - alpha) : 0;
        this.skillFx.sync(world, offX, offY, dt);
        this.floats.tick(dt);

        // 相机缩放 + 偏移 + 屏幕震动叠加（整层一起动，HUD 不受影响）
        let shakeX = 0;
        let shakeY = 0;
        if (this.shakeT > 0) {
            this.shakeT -= dt;
            const amp = this.shakeAmp * Math.max(0, this.shakeT) * 4;
            shakeX = Math.sin(this.shakeT * 71) * amp;
            shakeY = Math.cos(this.shakeT * 53) * amp;
        }
        this.root.setScale(this.zoom, this.zoom, 1);
        this.root.setPosition(-this.camX * this.zoom + shakeX, -this.camY * this.zoom + shakeY, 0);
    }

    /** 火苗粒子出生：篝火中心上方小范围，上升+摇曳+收缩淡出（柔光团染橙黄）。 */
    private spawnFlame (fire: number, x: number, y: number, strength: number): void {
        if (!this.flameLayer) return;
        let pt: FlameParticle | null = null;
        for (let i = 0; i < this.flames.length; i++) {
            if (this.flames[i].life <= 0) { pt = this.flames[i]; break; }
        }
        if (!pt) {
            if (this.flames.length >= 160) return;
            const asset = Res.assetBySkin(VIEW_SKINS.fxHeal);
            const name = asset ? Res.firstFrameName(asset) : null;
            if (!name) return;
            const node = Res.sprite(name, this.flameLayer, 0, -99999, 0.5);
            if (!node) return;
            pt = {
                node, sp: node.getComponent(Sprite) as Sprite,
                fire, life: 0, maxLife: 1, vx: 0, vy: 0, size: 0.5,
            };
            this.flames.push(pt);
        }
        // 确定性伪随机（表现层抖动不用 Math.random 也可以，但这里无数值影响，用时间散列）
        const s = Math.sin(this.time * 127.1 + fire * 311.7 + this.flames.length * 74.7) * 43758.5453;
        const r1 = s - Math.floor(s);
        const s2 = Math.sin(this.time * 269.5 + fire * 183.3) * 28001.8384;
        const r2 = s2 - Math.floor(s2);
        pt.fire = fire;
        pt.maxLife = 0.55 + r1 * 0.5;
        pt.life = pt.maxLife;
        pt.vx = (r2 - 0.5) * 26;
        pt.vy = (62 + r1 * 46) * (0.55 + 0.45 * strength);
        pt.size = (0.34 + r2 * 0.3) * (0.6 + 0.4 * strength);
        pt.node.setPosition(x + (r1 - 0.5) * 44, y + 26 + r2 * 14, 0);
    }

    private tickFlames (dt: number): void {
        for (let i = 0; i < this.flames.length; i++) {
            const pt = this.flames[i];
            if (pt.life <= 0) continue;
            pt.life -= dt;
            if (pt.life <= 0) {
                pt.node.setPosition(0, -99999, 0);
                continue;
            }
            const k = pt.life / pt.maxLife; // 1 新生 → 0 消散
            const pos = pt.node.position;
            const sway = Math.sin(this.time * 9 + i * 1.7) * 16;
            pt.node.setPosition(pos.x + (pt.vx + sway) * dt, pos.y + pt.vy * dt, 0);
            const sc = pt.size * (0.45 + 0.55 * k);
            pt.node.setScale(sc, sc * 1.35, 1);
            // 颜色从亮黄白 → 橙红，透明度随生命衰减
            const g = Math.round(120 + 110 * k);
            pt.sp.color = new Color(255, g, Math.round(40 * k), Math.round(215 * Math.min(1, k * 1.6)));
        }
    }

    /** 召雾雾层：相机相对漂移，淡入 1.5s / 淡出 2.5s 包络。 */
    private tickFog (dt: number): void {
        if (this.fogT > 0) this.fogT -= dt;
        const elapsed = this.fogDur - Math.max(0, this.fogT);
        let env = 0;
        if (this.fogT > 0) {
            env = Math.min(1, elapsed / 1.5, this.fogT / 2.5);
        }
        for (let i = 0; i < this.fogPuffs.length; i++) {
            const puff = this.fogPuffs[i];
            if (env <= 0) {
                puff.sp.color = new Color(215, 230, 240, 0);
                continue;
            }
            puff.ox += puff.vx * dt;
            if (puff.ox > 620) puff.ox = -620;
            const bob = Math.sin(this.time * 0.35 + puff.phase) * 36;
            puff.node.setPosition(this.camX + puff.ox, this.camY + puff.oy + bob, 0);
            puff.node.setScale(puff.scale, puff.scale * 0.62, 1);
            const a = Math.round(52 * env * (0.7 + 0.3 * Math.sin(this.time * 0.5 + puff.phase)));
            puff.sp.color = new Color(215, 230, 240, a);
        }
    }

    /** 骨墙表现：正式资产 prop:guqiang / guqiang_b 交替拼接，拉伸贴合墙段长宽。 */
    private syncWalls (world: World): void {
        const walls = world.walls;
        for (let i = 0; i < walls.length; i++) {
            let item = this.wallPool[i];
            if (!item) {
                const skin = i % 2 === 0 ? VIEW_SKINS.propBoneWall : VIEW_SKINS.propBoneWallB;
                const asset = Res.assetBySkin(skin);
                const name = asset ? Res.firstFrameName(asset) : null;
                if (!name) return;
                const node = Res.sprite(name, this.entityLayer, 0, -99999, 1);
                if (!node) return;
                const ut = node.getComponent(UITransform);
                if (ut) ut.anchorPoint = new Vec2(0.5, 0.5);
                item = { node, sp: node.getComponent(Sprite) as Sprite };
                this.wallPool[i] = item;
            }
            const w = walls[i];
            item.node.setPosition(w.x, w.y, 0);
            item.node.angle = w.ang * 180 / Math.PI;
            item.node.setScale(w.len / 96, (w.width * 2.4) / 96, 1);
            const alpha = w.life < 1 ? Math.round(255 * w.life) : 255;
            item.sp.color = new Color(255, 255, 255, alpha);
        }
        for (let i = walls.length; i < this.wallPool.length; i++) {
            this.wallPool[i].node.setPosition(0, -99999, 0);
        }
    }

    /** 震屏（秒 / 幅度 px）。 */
    shake (sec: number, amp: number): void {
        if (this.shakeScale <= 0) return;
        this.shakeT = sec;
        this.shakeAmp = amp * this.shakeScale;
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
