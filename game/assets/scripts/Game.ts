// 正式入口：启动 → 主菜单（角色 / 关卡 / 商城）→ 战斗 → 结算 → 回主菜单。
//
// 运行模型（方案 3.5）：
//   acc += dt; while (acc >= STEP) { world.step(STEP); acc -= STEP; }
//   alpha = acc / STEP; view.sync(world, alpha)
// 逻辑与帧率解耦，低帧率不改变战斗结果；领域层零 cc 依赖，可在 Node 无头跑。
import {
    _decorator, Camera, Component, JsonAsset, Layers, Node, UITransform, director, resources, sys,
} from 'cc';
import { Res } from './core/Res';
import { audio } from './core/AudioService';
import { Ui } from './core/Ui';
import { Log } from './core/Log';
import { timeService } from './core/Time';
import { ConfigManager } from './data/ConfigManager';
import { ConfigError } from './data/ConfigError';
import { BulletRow, DropRow, EnemyRow, PlayerRow, RunRow, SkillRow } from './data/tables';
import { World } from './domain/battle/World';
import { SKIP_COINS } from './domain/battle/Skills';
import { KV, memoryStore, SHAKE_SCALE } from './meta/Save';
import { Meta } from './meta/Meta';
import { BattleView } from './view/BattleView';
import { HudView } from './view/HudView';
import { Joystick } from './view/Joystick';
import { Screen } from './view/Screen';
import { viewSkinList } from './view/ViewAssets';
import { ScreenHost, ScreenName, Screens, uiSkinList } from './view/ui/Screens';
import { UiKit } from './view/ui/UiKit';

const { ccclass } = _decorator;

/** 主包配置表（方案 4.1：启动时一次性加载） */
const TABLES = ['core', 'player', 'enemy', 'bullet', 'drop', 'level', 'run', 'talent', 'shop', 'achievement', 'skill', 'daily'];

type GameState = 'boot' | 'menu' | 'battle' | 'result';

/** 存档存储：优先平台本地存储，不可用时退回内存（不卡启动）。 */
function localStore (): KV {
    try {
        const ls = sys.localStorage;
        if (ls) {
            ls.setItem('__xiyi_probe', '1');
            ls.removeItem('__xiyi_probe');
            return ls;
        }
    } catch (e) {
        Log.w('Game', '本地存储不可用，存档退回内存');
    }
    return memoryStore();
}

@ccclass('Game')
export class Game extends Component implements ScreenHost {
    cfg: ConfigManager | null = null;
    meta: Meta | null = null;

    private world: World | null = null;
    private view: BattleView | null = null;
    private hud: HudView | null = null;
    private stick: Joystick | null = null;
    private battleLayer: Node | null = null;
    private hudLayer: Node | null = null;
    private overlayLayer: Node | null = null;
    /** 局外 tab 容器（第四包）：跨战斗保留，面板缓存不丢；战斗时隐藏 */
    private shell: Node | null = null;
    /** 浮层（暂停 / 三选一 / 结算），与 shell 分开管理 */
    private screen: Node | null = null;
    private screenName = 'boot';
    /** 最近一次局外界面（resize 重建 shell 时回到同一页） */
    private lastShowName: ScreenName = 'home';
    private lastShowArg: any = undefined;
    /** resize 防抖计时（秒）：窗口尺寸稳定 0.15s 后才重应用适配并重建布局 */
    private resizeWait = -1;
    private state: GameState = 'boot';
    private paused = false;
    private toastNode: Node | null = null;

    private acc = 0;
    /** 命中停顿剩余（秒，第三包表现层时间缩放，不动 domain 步长） */
    private hitstopT = 0;
    private step = 1 / 30;
    private maxSteps = 5;
    private runs = 0;
    private ready = false;
    private bootError: string | null = null;

    async start (): Promise<void> {
        try {
            const manifest = await Res.loadManifest();
            Screen.apply(manifest.design.screen[0], manifest.design.screen[1]);

            this.cfg = await this.loadTables();
            const core = this.cfg.get<{ logicHz: number; maxStepsPerFrame: number; audio: { masterVolume: number }; joystick?: { radius: number; deadzone: number; zoneRatio?: number } }>('core', 'core');
            this.step = 1 / core.logicHz;
            this.maxSteps = core.maxStepsPerFrame;
            // 音效：主音量进配置；AudioContext 等首次交互再 unlock（自动播放策略）
            audio.init(core.audio ? core.audio.masterVolume : 0.8);
            if (core.audio) audio.initHitSounds(core.audio as any);
            this.node.on(Node.EventType.TOUCH_START, () => audio.unlock());

            await this.loadArt();

            this.meta = new Meta(this.cfg, localStore());
            this.meta.rollDaily(timeService.today());
            // 设置（第四包）：存档里的音效/BGM 开关音量覆盖配置主音量，启动即应用
            audio.applyAudioSettings(this.meta.data.settings);
            audio.setBgmIntensity(0.25);

            this.battleLayer = this.makeLayer('battleLayer');
            this.hudLayer = this.makeLayer('hudLayer');
            this.overlayLayer = this.makeLayer('overlayLayer');
            this.hud = new HudView(this.hudLayer, () => this.pause());
            this.hud.setVisible(false);

            const camera = this.findCamera();
            if (!camera) throw new Error('场景里找不到 UI 相机');
            this.stick = new Joystick(this.hudLayer, camera, core.joystick ? core.joystick.radius : 115, (x, y) => {
                const w = this.world;
                if (!w) return;
                w.input.moveX = x;
                w.input.moveY = y;
            });
            if (core.joystick) { this.stick.deadzone = core.joystick.deadzone; if (core.joystick.zoneRatio) this.stick.zoneRatio = core.joystick.zoneRatio; }
            this.stick.setEnabled(false);

            this.show('menu');
            this.ready = true;
            Log.i('Game', `就绪：清单 v${manifest.version}，${manifest.assets.length} 资产，逻辑 ${core.logicHz}Hz`);
        } catch (e: any) {
            this.fail(e);
        }
    }

    // ───────── 启动 ─────────

    private async loadTables (): Promise<ConfigManager> {
        const cfg = new ConfigManager();
        const loaded = await Promise.all(TABLES.map((name) => this.loadJson(`data/${name}`)));
        for (let i = 0; i < TABLES.length; i++) cfg.register(TABLES[i], loaded[i]);
        cfg.validate();
        return cfg;
    }

    private loadJson (path: string): Promise<any> {
        return new Promise((resolve, reject) => {
            resources.load(path, JsonAsset, (err, asset) => {
                if (err || !asset) reject(new Error(`配置表加载失败: ${path}`));
                else resolve((asset as JsonAsset).json);
            });
        });
    }

    /** 加载战斗 + 界面用到的贴图（清单 501 资产里的一小部分）。 */
    private async loadArt (): Promise<void> {
        const cfg = this.cfg as ConfigManager;
        const skins = viewSkinList().concat(uiSkinList());
        const add = (list: { skin: string }[]) => {
            for (let i = 0; i < list.length; i++) skins.push(list[i].skin);
        };
        const players = cfg.table<PlayerRow>('player');
        add(players);
        for (let i = 0; i < players.length; i++) {
            skins.push(players[i].ill, players[i].avatar);
        }
        add(cfg.table<EnemyRow>('enemy'));
        add(cfg.table<BulletRow>('bullet'));
        add(cfg.table<DropRow>('drop'));
        const runs = cfg.table<RunRow>('run');
        for (let i = 0; i < runs.length; i++) {
            skins.push(runs[i].bg);
            // 潮汐水面：低洼遮罩（mask 与底图同 id）+ 水面贴图
            skins.push('mask:' + runs[i].bg.split(':')[1]);
            skins.push(runs[i].water);
        }
        // 大世界装饰（deco 全层，散布用；总量 <1MB 启动期一次加载）
        const deco = Res.tier('deco');
        for (let i = 0; i < deco.length; i++) skins.push('deco:' + deco[i].id);
        // 技能：卡片图标 + 特效帧 + 觉醒图标
        const skills = cfg.table<SkillRow>('skill');
        for (let i = 0; i < skills.length; i++) {
            const k = skills[i];
            skins.push(k.icon);
            if (k.fx) skins.push(k.fx);
            if (k.awake && k.awake.icon) skins.push(k.awake.icon);
        }

        const missing = await Res.loadSkins(skins);
        if (missing.length) throw new Error(`清单里缺资产: ${missing.join(', ')}`);
    }

    private makeLayer (name: string): Node {
        const node = new Node(name);
        node.layer = Layers.Enum.UI_2D;
        const ut = node.addComponent(UITransform);
        const vis = Screen.visible();
        ut.setContentSize(vis.w, vis.h);
        this.node.addChild(node);
        return node;
    }

    private findCamera (): Camera | null {
        const parent = this.node.parent;
        const camNode = parent ? parent.getChildByName('Camera') : null;
        const cam = camNode ? camNode.getComponent(Camera) : null;
        if (cam) return cam;
        const scene = director.getScene();
        return scene ? scene.getComponentInChildren(Camera) : null;
    }

    private fail (e: any): void {
        const msg = e instanceof ConfigError
            ? `配置错误 ${e.code}：${e.message}`
            : String(e && e.message ? e.message : e);
        this.bootError = msg;
        Log.e('Game', msg, e && e.stack ? e.stack : '');
        // 启动失败要显式报错并显示错误码，不允许静默兜底（方案 4.1）
        const vis = Screen.visible();
        Ui.label('启动失败', { parent: this.node, x: 0, y: vis.h / 2 - 120, size: 32, color: 0xff5a5a });
        Ui.label(msg, { parent: this.node, x: 0, y: vis.h / 2 - 170, size: 18, color: 0xe8f1f2 });
    }

    // ───────── 界面流转（ScreenHost） ─────────

    /**
     * 切到某个局外界面（底部 tab / 选层子页）。战斗会被销毁。
     * tab 容器 shell 跨战斗保留：切 tab 只显隐缓存面板，带 arg 才重建目标面板。
     */
    show (name: ScreenName, arg?: any): void {
        const cfg = this.cfg;
        const meta = this.meta;
        const layer = this.overlayLayer;
        if (!cfg || !meta || !layer) return;
        this.lastShowName = name;
        this.lastShowArg = arg;
        this.clearScreen();
        this.destroyBattle();
        this.state = 'menu';
        this.paused = false;
        this.hud?.setVisible(false);
        this.stick?.setEnabled(false);
        audio.setBgmIntensity(0.25);
        if (!this.shell || !this.shell.isValid) {
            this.shell = Screens.build(layer, this, name, arg);
        } else {
            this.shell.active = true;
            Screens.showPanel(this.shell, this, name, arg);
        }
        this.screenName = name === 'menu' ? 'home' : name;
    }

    /** 开一局。seed 只在调试时传（复现用）。 */
    startBattle (charId: string, layerId: string, seed?: number, endless = false): void {
        const cfg = this.cfg;
        const meta = this.meta;
        const layer = this.battleLayer;
        if (!this.ready || !cfg || !meta || !layer) return;
        this.clearScreen();
        this.destroyBattle();
        if (this.shell) this.shell.active = false;
        audio.setBgmIntensity(1);

        this.runs++;
        this.state = 'battle';
        this.paused = false;
        this.screenName = 'battle';
        // 种子：日期 + 局数（GDD 8.4）；调试时可传固定种子复现
        const s = seed !== undefined ? seed : ((timeService.now() ^ (this.runs * 0x9e3779b1)) | 0);
        const world = new World(cfg, s, layerId, charId, meta.runMods(), {
            unlockedSkillIds: meta.availableSkillIds(),
            cameraZoom: meta.data.settings.cameraZoom,
            endless,
        });
        this.world = world;
        // 设置覆盖（第四包）：视角缩放 / 震屏强度在开局时注入 view
        const settings = meta.data.settings;
        this.view = new BattleView(layer, world, {
            cameraZoom: settings.cameraZoom,
            shakeScale: SHAKE_SCALE[settings.shakeLevel] ?? 1,
        });
        this.view.onHitstop = (sec: number) => {
            if (sec > this.hitstopT) this.hitstopT = sec;
        };
        this.hitstopT = 0;
        this.acc = 0;
        this.hud?.reset();
        this.hud?.setVisible(true);
        this.stick?.setEnabled(true);
        world.events.on('RunEnded', (ev) => this.onRunEnded(ev.result));
        world.events.on('EndlessWave', (ev) => this.toast(`无尽模式 · 第 ${ev.wave} 波`));
        Log.i('Game', `开局：${charId} @ ${layerId}，种子 ${s}`);
        if (meta.data.runs === 0) {
            // 新手引导（第六包）：首局三段提示，toast 依次播，不打断操作
            this.toast('拖动屏幕移动 · 武器自动攻击');
            this.scheduleOnce(() => {
                if (this.state === 'battle') this.toast('涨潮时站进光圈，避开红色预警');
            }, 6);
            this.scheduleOnce(() => {
                if (this.state === 'battle') this.toast('升级三选一强化技能，撑满时长通关');
            }, 14);
        }
    }

    /** 暂停面板的「继续」。 */
    resume (): void {
        if (this.state !== 'battle') return;
        this.clearScreen();
        this.paused = false;
        this.screenName = 'battle';
        this.stick?.setEnabled(true);
    }

    /** 暂停面板的「放弃本局」：按失败结算（只拿击杀奖励），回主菜单。 */
    quitBattle (): void {
        const world = this.world;
        const meta = this.meta;
        if (world && meta && !world.ended) {
            meta.recordAnalytics(Object.assign({ ts: timeService.now() }, world.analytics()));
            meta.settle(world.run, {
                kills: world.stats.kills,
                cleared: false,
                time: world.time,
                bonusCoins: world.coins,
                bonusCoinPct: world.skills.coinPct,
            });
        }
        this.show('home', { refreshAll: true });
    }

    private pause (): void {
        const layer = this.overlayLayer;
        if (this.state !== 'battle' || this.paused || !layer) return;
        // 三选一挂起时世界本来就停着，不再叠暂停面板
        if (this.world && (this.world.pendingChoice || this.world.pendingRestChoice)) return;
        this.paused = true;
        this.stick?.setEnabled(false);
        this.screen = Screens.pause(layer, this);
        this.screenName = 'pause';
    }

    private onRunEnded (result: 'defeat' | 'timeout'): void {
        const world = this.world;
        const cfg = this.cfg;
        const meta = this.meta;
        const layer = this.overlayLayer;
        if (!world || !cfg || !meta || !layer) return;

        const run = world.run;
        meta.recordAnalytics(Object.assign({ ts: timeService.now() }, world.analytics()));
        const settle = meta.settle(run, {
            kills: world.stats.kills,
            cleared: result === 'timeout',
            time: world.time,
            bonusCoins: world.coins,
            bonusCoinPct: world.skills.coinPct,
        });
        let endlessInfo: any = null;
        if (world.endless) {
            const rec = world.endlessRecord();
            const isBest = meta.recordEndless(rec);
            endlessInfo = { wave: rec.wave, timeSec: rec.timeSec, kills: rec.kills, isBest, best: meta.data.endlessBest };
        }
        const runs = cfg.table<RunRow>('run');
        let nextLayerId: string | null = null;
        for (let i = 0; i < runs.length; i++) {
            if (runs[i].index === run.index + 1 && meta.isLayerUnlocked(runs[i])) nextLayerId = runs[i].id;
        }

        this.state = 'result';
        this.screenName = 'result';
        audio.setBgmIntensity(0.25);
        this.hud?.setVisible(false);
        this.stick?.setEnabled(false);
        this.screen = Screens.result(layer, this, {
            run,
            charId: world.playerId,
            outcome: result,
            kills: world.stats.kills,
            level: world.stats.level,
            time: world.time,
            settle,
            nextLayerId,
            endless: endlessInfo,
        });
    }

    /** 顶部提示（1.6 秒后自动消失；重建界面不会清掉它）。 */
    toast (msg: string): void {
        const layer = this.overlayLayer;
        if (!layer) return;
        if (this.toastNode) {
            this.toastNode.destroy();
            this.toastNode = null;
        }
        const vis = Screen.visible();
        const w = Math.min(680, msg.length * 24 + 70);
        const node = UiKit.box(layer, w, 60, 0, vis.h / 2 - 200, 0x0b1a24, 225, 30);
        UiKit.text(node, msg, 0, 0, 22, 0xffffff);
        this.toastNode = node;
        this.scheduleOnce(() => {
            if (this.toastNode === node) {
                node.destroy();
                this.toastNode = null;
            }
        }, 1.6);
    }

    private clearScreen (): void {
        if (this.screen) {
            this.screen.destroy();
            this.screen = null;
        }
    }

    private destroyBattle (): void {
        if (this.view) {
            this.view.destroy();
            this.view = null;
        }
        this.world = null;
    }

    // ───────── 窗口适配（第五包） ─────────

    /**
     * 窗口尺寸变化（拖拽/旋转/全屏）→ 防抖后重选适配策略并重建布局：
     * 局外重建 shell（tab 栏重新贴底），局内 HUD 重新贴边。
     * 旧版从不处理 resize，是「界面停在屏幕中间」的另一半根因。
     */
    private checkResize (dt: number): void {
        if (Screen.frameChanged()) this.resizeWait = 0.15;
        if (this.resizeWait < 0) return;
        this.resizeWait -= dt;
        if (this.resizeWait >= 0 || Screen.frameChanged()) return;
        this.resizeWait = -1;
        Screen.applyPolicy();
        const vis = Screen.visible();
        const layers = [this.battleLayer, this.hudLayer, this.overlayLayer];
        for (let i = 0; i < layers.length; i++) {
            const ut = layers[i] ? layers[i]!.getComponent(UITransform) : null;
            if (ut) ut.setContentSize(vis.w, vis.h);
        }
        if (this.state === 'menu') {
            if (this.shell) {
                this.shell.destroy();
                this.shell = null;
            }
            this.show(this.lastShowName, this.lastShowArg);
        } else if (this.hud) {
            this.hud.layout();
        }
        Log.i('Game', `窗口适配重建：可见 ${Math.round(vis.w)}×${Math.round(vis.h)}`);
    }

    // ───────── 每帧 ─────────

    update (dt: number): void {
        if (this.ready) this.checkResize(dt);
        if (!this.ready || this.state !== 'battle' || this.paused) return;
        const world = this.world;
        if (!world || !this.view || !this.hud) return;

        // 命中停顿：表现层时间缩放，逻辑步长不变、只是这几帧不喂 acc
        let effDt = dt;
        if (this.hitstopT > 0) {
            this.hitstopT -= dt;
            effDt = dt * 0.08;
        }
        // dt 上限是防卡顿的结构性保护（切后台回来不要一次补几百步）
        this.acc += effDt > 0.1 ? 0.1 : effDt;
        let n = 0;
        while (this.acc >= this.step && n < this.maxSteps) {
            world.step(this.step);
            this.acc -= this.step;
            n++;
        }
        if (n === this.maxSteps) this.acc = 0;

        this.view.sync(world, this.acc / this.step, dt);
        this.hud.update(world);

        // 升级三选一：领域层挂起卡组时把面板摆出来
        if (world.pendingChoice && !this.screen) this.showLevelUp();
        // 休息房三选一（第四包）：进篝火触发，弹面板期间暂停世界
        else if (world.pendingRestChoice && !this.screen) this.showRestChoice();
    }

    // ───────── 局内：升级三选一 ─────────

    private showLevelUp (): void {
        const world = this.world;
        const layer = this.overlayLayer;
        if (!world || !layer || !world.pendingChoice) return;
        this.clearScreen();
        this.stick?.setEnabled(false);
        this.screenName = 'levelup';
        // 三选一出现音：含稀有以上卡（保底/自然出）用更亮的 cardRare
        const hasRare = world.pendingChoice.some((c: any) => c.kind !== 'stat' && c.rarity && c.rarity !== 'common');
        audio.play(hasRare ? 'cardRare' : 'cardOffer');
        this.screen = Screens.levelUp(layer, {
            level: world.stats.level,
            cards: world.pendingChoice,
            refreshesLeft: world.skills.refreshesLeft,
            skipCoins: SKIP_COINS,
            onChoose: (i: number) => {
                audio.play('cardChoose');
                world.choose(i);
                this.closeLevelUp();
            },
            onRefresh: () => {
                if (world.refresh()) this.showLevelUp();
                else this.toast('没有免费刷新次数了');
            },
            onSkip: () => {
                world.skip();
                this.closeLevelUp();
            },
        });
    }

    private showRestChoice (): void {
        const world = this.world;
        const layer = this.overlayLayer;
        if (!world || !layer || !world.pendingRestChoice) return;
        this.clearScreen();
        this.stick?.setEnabled(false);
        this.screenName = 'rest';
        audio.play('cardOffer');
        this.screen = Screens.restChoice(layer, {
            options: world.pendingRestChoice.options,
            onChoose: (i: number) => {
                audio.play('cardChoose');
                world.chooseRest(i);
                this.closeLevelUp();
            },
        });
    }

    private closeLevelUp (): void {
        this.clearScreen();
        if (this.state === 'battle') {
            this.screenName = 'battle';
            this.stick?.setEnabled(true);
        }
    }

    // ───────── 调试接口（dev 桥用，发布不含） ─────────

    isReady (): boolean {
        return this.ready;
    }

    getBootError (): string | null {
        return this.bootError;
    }

    getWorld (): World | null {
        return this.world;
    }

    getScreenName (): string {
        return this.screenName;
    }

    getState (): string {
        return this.state;
    }

    /** 当前界面的可点热点（世界坐标）。 */
    getTaps (): { id: string; x: number; y: number }[] {
        return UiKit.taps();
    }

    /** 存档快照（自测断言用）。 */
    getMetaSnapshot (): any {
        const m = this.meta;
        if (!m) return null;
        return {
            coins: m.data.coins,
            xiyu: m.data.xiyu,
            crystal: m.data.crystal,
            cleared: m.data.cleared,
            selectedChar: m.data.selectedChar,
            selectedLayer: m.data.selectedLayer,
            talents: Object.assign({}, m.data.talents),
            owned: m.data.owned.slice(),
            achievements: m.data.achievements.slice(),
            totalKills: m.data.totalKills,
            runs: m.data.runs,
            tickets: m.data.tickets,
            pages: m.data.pages,
            sand: m.data.sand,
            unlockedSkills: m.unlockedSkills(),
            gachaPity: m.data.gachaPity,
            gachaTotal: m.data.gachaTotal,
            settings: Object.assign({}, m.data.settings),
        };
    }

    /** 重开一局（用当前选中的角色与关卡；调试时可传固定种子）。 */
    restart (seed?: number): void {
        const m = this.meta;
        if (!this.ready || !m) return;
        this.startBattle(m.selectedCharRow().id, m.selectedLayerRow().id, seed);
    }

    /** 局内技能快照（自测断言用）。 */
    getSkillSnapshot (): any {
        const w = this.world;
        if (!w) return null;
        return {
            pending: w.pendingChoice ? w.pendingChoice.map((c) => ({ id: c.id, kind: c.kind, name: c.name, tag: c.tag, text: c.text })) : null,
            actives: w.skills.actives.map((s) => ({ id: s.id, level: s.level, awake: s.awake })),
            passives: w.skills.passives.map((s) => ({ id: s.id, level: s.level })),
            slots: w.skills.slots(),
            refreshesLeft: w.skills.refreshesLeft,
            coins: w.coins,
            zones: w.zones.length,
            summons: w.summons.length,
        };
    }

    /** 给玩家直接加经验（自测 / 调试用：快速触发三选一）。 */
    debugAddXp (v: number): void {
        if (this.world) this.world.addXp(v);
    }

    getViewStats (): { views: number; pooled: number; fx: number; floats: number; skillFx: number } | null {
        return this.view ? this.view.stats() : null;
    }
}
