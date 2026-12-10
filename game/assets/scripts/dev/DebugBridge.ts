// dev 专用：调试桥 —— 把运行时状态挂到 window.__xiyi，并写 #xiyi-ready 供无头脚本读取。
//
// 只在 dev 场景挂载，发布包不含。正式入口（Game.ts）不依赖这个文件。
import { Camera, director, screen, view } from 'cc';
import { Game } from '../Game';
import { Screen } from '../view/Screen';

export class DebugBridge {
    private game: Game;
    private timer: any = null;

    constructor (game: Game) {
        this.game = game;
        const g = globalThis as any;
        g.__xiyi = {
            game,
            ready: () => this.game.isReady(),
            error: () => this.game.getBootError(),
            snapshot: () => this.snapshot(),
            layout: () => this.layout(),
            setInput: (x: number, y: number) => {
                const w = this.game.getWorld();
                if (!w) return;
                w.input.moveX = x;
                w.input.moveY = y;
            },
            restart: (seed?: number) => this.game.restart(seed),
            screen: () => this.game.getScreenName(),
            state: () => this.game.getState(),
            taps: () => this.game.getTaps(),
            meta: () => this.game.getMetaSnapshot(),
            start: (charId: string, layerId: string, seed?: number) => this.game.startBattle(charId, layerId, seed),
            show: (name: any, arg?: any) => this.game.show(name, arg),
            skill: () => this.game.getSkillSnapshot(),
            addXp: (v: number) => this.game.debugAddXp(v),
            choose: (i: number) => {
                const w = this.game.getWorld();
                if (w) w.choose(i);
            },
            skip: () => {
                const w = this.game.getWorld();
                if (w) w.skip();
            },
            /** 潮孽 / 潮主调试 */
            boss: () => {
                const w = this.game.getWorld();
                if (!w) return null;
                const b = w.boss;
                return b ? { id: b.id, refId: b.refId, hp: b.hp, maxHp: b.maxHp, phase: b.phase, x: Math.round(b.x), y: Math.round(b.y), invuln: b.invulnT } : null;
            },
            telegraphs: () => {
                const w = this.game.getWorld();
                if (!w) return [];
                return w.telegraphs.map((t) => ({ id: t.id, shape: t.shape, x: Math.round(t.x), y: Math.round(t.y), r: t.r, len: t.len, warn: t.warn, t: +t.t.toFixed(2), fired: t.fired, color: t.color }));
            },
            spawnElite: (id: string) => {
                const w = this.game.getWorld();
                return w ? w.spawnEnemy(id) : null;
            },
            spawnBoss: () => {
                const w = this.game.getWorld();
                if (!w || !w.run.boss) return null;
                w.time = Math.max(w.time, w.run.duration);
                return w.run.boss;
            },
            killBoss: () => {
                const w = this.game.getWorld();
                if (!w || !w.boss) return false;
                w.boss.invulnT = 0;
                w.damage.resolve(w, w.player, w.player, w.boss, w.boss.hp + 9999);
                return true;
            },
            /** 把玩家血量拉满（自测用） */
            heal: () => {
                const w = this.game.getWorld();
                if (!w || !w.player) return;
                w.player.hp = w.player.maxHp;
            },
        };
        this.poll();
    }

    /** 轮询到就绪（或启动失败）后写 DOM 标记，无头脚本靠它判断可以开始操作了。 */
    private poll (): void {
        const g = globalThis as any;
        this.timer = g.setInterval(() => {
            const err = this.game.getBootError();
            if (!this.game.isReady() && !err) return;
            if (this.timer) g.clearInterval(this.timer);
            this.timer = null;
            const el = g.document.createElement('div');
            el.id = 'xiyi-ready';
            el.textContent = JSON.stringify({ ready: this.game.isReady(), error: err, snapshot: this.snapshot() });
            g.document.body.appendChild(el);
        }, 100);
    }

    /** 一帧里的关键数字：领域状态 + 表现层数量。 */
    snapshot (): any {
        const w = this.game.getWorld();
        if (!w) {
            return {
                ready: this.game.isReady(),
                screen: this.game.getScreenName(),
                state: this.game.getState(),
                drawCalls: this.drawCalls(),
                meta: this.game.getMetaSnapshot(),
            };
        }
        const p = w.player;
        const enemies: any[] = [];
        const bullets: number[] = [];
        const drops: number[] = [];
        for (let i = 0; i < w.entities.length; i++) {
            const e = w.entities[i];
            if (e.kind === 'enemy') enemies.push({ id: e.id, x: Math.round(e.x), y: Math.round(e.y), hp: e.hp, act: e.action });
            else if (e.kind === 'bullet') bullets.push(Math.round(e.x), Math.round(e.y));
            else if (e.kind === 'drop') drops.push(Math.round(e.x), Math.round(e.y));
        }
        return {
            ready: this.game.isReady(),
            screen: this.game.getScreenName(),
            state: this.game.getState(),
            time: +w.time.toFixed(2),
            ended: w.ended,
            result: w.result,
            drawCalls: this.drawCalls(),
            stats: { level: w.stats.level, xp: w.stats.xp, kills: w.stats.kills },
            player: p ? { x: Math.round(p.x), y: Math.round(p.y), hp: p.hp, maxHp: p.maxHp, act: p.action, flip: p.flip } : null,
            input: { x: +w.input.moveX.toFixed(2), y: +w.input.moveY.toFixed(2) },
            counts: { entities: w.entities.length, enemies: enemies.length, bullets: bullets.length >> 1, drops: drops.length >> 1 },
            enemies: enemies.slice(0, 6),
            bullets: bullets.slice(0, 12),
            view: this.game.getViewStats(),
            skill: this.game.getSkillSnapshot(),
            telegraphs: w.telegraphs.length,
            coins: w.coins,
        };
    }

    /** 当前帧 DrawCall（验收项「战斗场景 DrawCall ≤ 300」用）。 */
    private drawCalls (): number | null {
        try {
            return (director.root as any).device.numDrawCalls as number;
        } catch (e) {
            return null;
        }
    }

    /** 屏幕适配诊断：设计分辨率 / 缩放 / 画布与相机世界坐标。 */    layout (): any {
        const d = view.getDesignResolutionSize();
        const vis = Screen.visible();
        const canvas = this.game.node.parent;
        const camNode = canvas ? canvas.getChildByName('Camera') : null;
        const cam = camNode ? camNode.getComponent(Camera) : null;
        const cw = canvas ? canvas.getWorldPosition() : null;
        const nw = this.game.node.getWorldPosition();
        return {
            design: [d.width, d.height],
            scale: [view.getScaleX(), view.getScaleY()],
            window: [screen.windowSize.width, screen.windowSize.height],
            visible: [vis.w, vis.h],
            canvasWorld: cw ? [cw.x, cw.y, cw.z] : null,
            nodeWorld: [nw.x, nw.y, nw.z],
            camWorld: cam ? (() => { const c = cam.node.getWorldPosition(); return [c.x, c.y, c.z]; })() : null,
            orthoHeight: cam ? cam.orthoHeight : null,
        };
    }
}
