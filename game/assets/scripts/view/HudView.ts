// HUD：血条 / 经验条 / 等级 / 计时与击杀 / 暂停按钮。
//
// 贴边用 Screen.visible() 的可见尺寸，不写死 1334——真机比例一变 HUD 仍在屏幕内。
// 血条 = 真实底框贴图 + 真实填充贴图（FILLED 裁切），洞的位置是实测值（ViewAssets.FRAME_HOLES）。
import { Color, Graphics, Layers, Node, Sprite, UIOpacity, UITransform } from 'cc';
import { Res } from '../core/Res';
import { Ui } from '../core/Ui';
import { AssetInfo } from '../core/Manifest';
import { EnemyRow, LevelRow } from '../data/tables';
import { World } from '../domain/battle/World';
import { Screen } from './Screen';
import { FILL_CONTENT, FRAME_HOLES, VIEW_SKINS } from './ViewAssets';

export class HudView {
    readonly node: Node;
    private hpFill: Sprite;
    private expFill: Sprite;
    private hpText: Node;
    private levelText: Node;
    private timeText: Node;
    private skillLayer: Node;
    private skillSig = '';
    /** 潮主血条（没有潮主时整块隐藏） */
    private bossNode: Node;
    private bossFill: Sprite;
    private bossText: Node;
    private bossSig = '';
    private last = { hp: '', level: '', time: '' };
    /** 潮位条填充（竖置，fillRange = 当前状态进度）+ 状态文字 */
    private tideFill: Sprite | null = null;
    private tideFrame: Sprite | null = null;
    private tideText: Node | null = null;
    private tideSig = '';
    /** 翼能格（左下角一排，格数变了才重建） */
    private wingLayer: Node;
    private wingSig = '';
    private wingCells: Sprite[] = [];
    /** 可重排的贴边节点（第五包 resize 时 layout() 重新贴边） */
    private hpFrame: Node;
    private expFrame: Node;
    private bossFrame: Node;
    private pauseBtn: Node | null = null;
    private tideFrameNode: Node | null = null;
    /** 低血量红边警告（四边半透明红框，血量 <30% 时脉动） */
    private lowHpNode: Node;
    private lowHpG: Graphics;
    private lowHpOpacity: UIOpacity;
    /** 潮汐切换预警横幅（切换前 3s 顶部居中闪烁） */
    private tideWarn: Node;
    private tideWarnSig = '';

    constructor (parent: Node, onPause?: () => void) {
        this.node = new Node('hud');
        parent.addChild(this.node);

        const vis = Screen.visible();
        const top = vis.h / 2;

        this.timeText = Ui.label('', { parent: this.node, x: 0, y: top - 22, size: 20, color: 0xe8f1f2 });
        const hpBar = this.makeBar(this.node, VIEW_SKINS.hudHpFrame, VIEW_SKINS.fillHp, 0, top - 58);
        this.hpFill = hpBar.fill;
        this.hpFrame = hpBar.frame;
        this.hpText = Ui.label('', { parent: this.node, x: 0, y: top - 58, size: 16, color: 0xffffff });
        const expBar = this.makeBar(this.node, VIEW_SKINS.hudExpFrame, VIEW_SKINS.fillExp, 0, top - 94);
        this.expFill = expBar.fill;
        this.expFrame = expBar.frame;

        // 潮主血条：名字 + 宽条，放在技能条下面
        this.bossNode = new Node('boss');
        this.node.addChild(this.bossNode);
        const bossBar = this.makeBar(this.bossNode, VIEW_SKINS.hudBossFrame, VIEW_SKINS.fillBoss, 0, top - 252);
        this.bossFill = bossBar.fill;
        this.bossFrame = bossBar.frame;
        this.bossText = Ui.label('', { parent: this.bossNode, x: 0, y: top - 252, size: 16, color: 0xffffff });
        this.bossNode.active = false;
        this.levelText = Ui.label('', { parent: this.node, x: -190, y: top - 94, size: 16, color: 0xffffff });

        // 潮位条：左侧竖置（GDD 4.5.3 屏幕边缘），填充 = 当前潮位进度，预警期闪烁
        const gaugeAsset = Res.assetBySkin(VIEW_SKINS.hudTideGauge);
        const gaugeName = gaugeAsset ? Res.firstFrameName(gaugeAsset) : null;
        if (gaugeName) {
            const gx = -vis.w / 2 + 42;
            const gy = top - 380;
            const frame = Res.sprite(gaugeName, this.node, gx, gy, 1);
            if (frame) {
                this.tideFrameNode = frame;
                this.tideFrame = frame.getComponent(Sprite) as Sprite;
                const fillAsset = Res.assetBySkin(VIEW_SKINS.fillCommon);
                const fillName = fillAsset ? Res.firstFrameName(fillAsset) : null;
                if (fillName) {
                    // inner [29,57,6,85]（清单实测）：填充落在底框内槽，竖向生长
                    const fill = Res.sprite(fillName, frame, 0, -28, 1);
                    if (fill) {
                        const sp = fill.getComponent(Sprite) as Sprite;
                        sp.type = Sprite.Type.FILLED;
                        sp.fillType = Sprite.FillType.VERTICAL;
                        sp.fillStart = 0;
                        sp.fillRange = 0;
                        fill.setScale(10 / FILL_CONTENT.w, 85 / FILL_CONTENT.h, 1);
                        this.tideFill = sp;
                    }
                }
            }
            this.tideText = Ui.label('', { parent: this.node, x: gx, y: gy - 118, size: 16, color: 0xe8f1f2 });
        }

        // 翼能格：左下角（GDD 4.6.1）
        this.wingLayer = new Node('wing');
        this.node.addChild(this.wingLayer);

        // 技能图标条：主动一行、被动一行（列表变了才重建）
        this.skillLayer = new Node('skills');
        this.node.addChild(this.skillLayer);

        const pause = Res.assetBySkin(VIEW_SKINS.hudPause);
        const pauseName = pause ? Res.firstFrameName(pause) : null;
        if (pauseName) {
            const btn = Res.sprite(pauseName, this.node, vis.w / 2 - 48, top - 58, 1);
            if (btn) {
                this.pauseBtn = btn;
                if (onPause) btn.on(Node.EventType.TOUCH_END, () => onPause());
            }
        }

        // 低血量红边：四边渐隐红框，默认隐藏，update 里按血量脉动（纯表现）
        this.lowHpNode = new Node('lowHp');
        this.lowHpNode.layer = Layers.Enum.UI_2D;
        this.lowHpNode.addComponent(UITransform);
        this.lowHpG = this.lowHpNode.addComponent(Graphics);
        this.lowHpOpacity = this.lowHpNode.addComponent(UIOpacity);
        this.node.addChild(this.lowHpNode);
        this.lowHpNode.active = false;

        // 潮汐切换预警横幅：顶部居中大字，切换前 3s 显示
        this.tideWarn = Ui.label('', { parent: this.node, x: 0, y: top - 300, size: 34, color: 0xffb35a });
        this.tideWarn.active = false;
        this.layout();
    }

    /** 按当前可见尺寸重新贴边（构造时 + 窗口 resize 后调用）。 */
    layout (): void {
        const vis = Screen.visible();
        const top = vis.h / 2;
        this.timeText.setPosition(0, top - 22, 0);
        this.hpFrame.setPosition(0, top - 58, 0);
        this.hpText.setPosition(0, top - 58, 0);
        this.expFrame.setPosition(0, top - 94, 0);
        this.levelText.setPosition(-190, top - 94, 0);
        this.bossFrame.setPosition(0, top - 252, 0);
        this.bossText.setPosition(0, top - 252, 0);
        if (this.pauseBtn) this.pauseBtn.setPosition(vis.w / 2 - 48, top - 58, 0);
        if (this.tideFrameNode) this.tideFrameNode.setPosition(-vis.w / 2 + 42, top - 380, 0);
        if (this.tideText) this.tideText.setPosition(-vis.w / 2 + 42, top - 498, 0);
        this.tideWarn.setPosition(0, top - 300, 0);
        // 红边按可见尺寸重画
        const g = this.lowHpG;
        const w = vis.w;
        const h = vis.h;
        const edge = 46;
        g.clear();
        g.fillColor = new Color(255, 45, 45, 90);
        g.rect(-w / 2, h / 2 - edge, w, edge);
        g.rect(-w / 2, -h / 2, w, edge);
        g.rect(-w / 2, -h / 2, edge, h);
        g.rect(w / 2 - edge, -h / 2, edge, h);
        g.fill();
        // 技能条/翼能格位置依赖 vis，失效缓存让下帧重排
        this.skillSig = '';
        this.wingSig = '';
    }

    /** 底框 + 填充，返回填充 Sprite 与底框节点（fillRange 表示比例）。 */
    private makeBar (parent: Node, frameSkin: string, fillSkin: string, x: number, y: number): { fill: Sprite; frame: Node } {
        const frameAsset = Res.assetBySkin(frameSkin);
        const fillAsset = Res.assetBySkin(fillSkin);
        const hole = FRAME_HOLES[frameSkin];
        const frameName = frameAsset ? Res.firstFrameName(frameAsset) : null;
        const fillName = fillAsset ? Res.firstFrameName(fillAsset) : null;
        if (!frameAsset || !fillAsset || !hole || !frameName || !fillName) {
            throw new Error(`HUD 条缺失: ${frameSkin} / ${fillSkin}`);
        }
        const frame = Res.sprite(frameName, parent, x, y, 1);
        if (!frame) throw new Error(`HUD 底框贴图没加载: ${frameSkin}`);

        // 洞中心相对底框中心的偏移：图像坐标 y 向下，画布 y 向上
        const fw = frameAsset.frames[0].rect.w;
        const fh = frameAsset.frames[0].rect.h;
        const cx = hole.x + hole.w / 2 - fw / 2;
        const cy = -(hole.y + hole.h / 2 - fh / 2);

        const fill = Res.sprite(fillName, frame, cx, cy, 1);
        if (!fill) throw new Error(`HUD 填充贴图没加载: ${fillSkin}`);
        const sp = fill.getComponent(Sprite) as Sprite;
        sp.type = Sprite.Type.FILLED;
        sp.fillType = Sprite.FillType.HORIZONTAL;
        sp.fillStart = 0;
        sp.fillRange = 1;
        fill.setScale(hole.w / FILL_CONTENT.w, hole.h / FILL_CONTENT.h, 1);
        return { fill: sp, frame };
    }

    /** 开新局时清空技能条缓存。 */
    reset (): void {
        this.skillSig = '';
        this.skillLayer.removeAllChildren();
        this.bossSig = '';
        this.bossNode.active = false;
    }

    /** 局外界面时整体隐藏。 */
    setVisible (v: boolean): void {
        this.node.active = v;
    }

    update (world: World): void {
        const p = world.player;
        const hp = p && p.maxHp > 0 ? p.hp / p.maxHp : 0;
        this.hpFill.fillRange = hp < 0 ? 0 : (hp > 1 ? 1 : hp);
        this.expFill.fillRange = this.xpRatio(world);

        this.setText('hp', this.hpText, p ? `${Math.ceil(p.hp)} / ${p.maxHp}` : '');
        this.setText('level', this.levelText, `Lv.${world.stats.level}`);
        const left = Math.max(0, world.run.duration - world.time);
        const sec = Math.floor(left);
        const mm = Math.floor(sec / 60);
        const ss = sec % 60;
        const bossAlive = !!(world.boss && world.boss.alive);
        if (bossAlive) this.setText('time', this.timeText, `潮主战　击杀 ${world.stats.kills}`);
        else this.setText('time', this.timeText, `${mm}:${ss < 10 ? '0' : ''}${ss}　击杀 ${world.stats.kills}`);
        this.syncBoss(world, bossAlive);
        this.syncSkills(world);
        this.syncTide(world);
        this.syncWing(world);
        // 低血量警告：<30% 红边脉动（越低越急），纯表现不碰判定
        const low = hp > 0 && hp < 0.3;
        if (low !== this.lowHpNode.active) this.lowHpNode.active = low;
        if (low) {
            const pulse = 0.55 + 0.45 * Math.sin(world.time * (hp < 0.15 ? 9 : 5));
            this.lowHpOpacity.opacity = Math.round(255 * pulse);
        }
    }

    /** 技能图标条：主动 / 被动各一行，槽位底 + 图标 + 等级。 */
    private syncSkills (world: World): void {
        const list = world.skills.list();
        let sig = '';
        for (let i = 0; i < list.length; i++) {
            sig += list[i].id + ':' + list[i].level + (list[i].awake ? 'a' : '') + ',';
        }
        if (sig === this.skillSig) return;
        this.skillSig = sig;

        this.skillLayer.removeAllChildren();
        const vis = Screen.visible();
        const top = vis.h / 2;
        const slotAsset = Res.assetBySkin(VIEW_SKINS.hudSkillSlot);
        const slotName = slotAsset ? Res.firstFrameName(slotAsset) : null;
        if (!slotName) return;
        let ai = 0;
        let pi = 0;
        for (let i = 0; i < list.length; i++) {
            const s = list[i];
            const active = s.kind === 'active';
            const idx = active ? ai++ : pi++;
            const x = -vis.w / 2 + 46 + idx * 58;
            const y = top - (active ? 146 : 204);
            // 槽位底 128px → 54px；图标 96px → 34px；等级角标不跟着缩放，保证读得清
            const slot = Res.sprite(slotName, this.skillLayer, x, y, 0.42);
            if (!slot) continue;
            const iconAsset = Res.assetBySkin(s.icon);
            const iconName = iconAsset ? Res.firstFrameName(iconAsset) : null;
            if (iconName) Res.sprite(iconName, this.skillLayer, x, y, 0.36);
            Ui.label(String(s.level), {
                parent: this.skillLayer, x: x + 19, y: y - 19, size: 15,
                color: s.awake ? 0xffd66b : 0xffffff,
            });
        }
    }

    /** 潮主血条：没有潮主时隐藏。 */
    private syncBoss (world: World, alive: boolean): void {
        const b = world.boss;
        if (!alive || !b) {
            if (this.bossNode.active) this.bossNode.active = false;
            return;
        }
        if (!this.bossNode.active) this.bossNode.active = true;
        const r = b.maxHp > 0 ? b.hp / b.maxHp : 0;
        this.bossFill.fillRange = r < 0 ? 0 : (r > 1 ? 1 : r);
        const row = world.cfg.get<EnemyRow>('enemy', b.refId);
        const sig = row.name + '|' + b.phase;
        if (sig !== this.bossSig) {
            this.bossSig = sig;
            Ui.setText(this.bossText, row.name + (b.phase > 0 ? ' · 阶段 ' + (b.phase + 1) : ''));
        }
    }

    /** 潮位条：填充进度 + 状态名/倒计时；切换前 3s 预警闪烁（GDD 4.5.1）。 */
    private syncTide (world: World): void {
        const tide = world.tide;
        if (this.tideFill) {
            const dur = tide.stateDur();
            this.tideFill.fillRange = dur > 0 ? Math.min(1, tide.tInState / dur) : 0;
            this.tideFill.color = tide.state === 'high'
                ? new Color(90, 190, 255, 255)
                : (tide.state === 'low' ? new Color(255, 205, 110, 255) : new Color(170, 220, 200, 255));
        }
        if (this.tideFrame) {
            const warn = tide.timeToNext() <= 3;
            const blink = warn && Math.floor(world.time * 4) % 2 === 0;
            this.tideFrame.color = blink ? new Color(255, 120, 120, 255) : Color.WHITE;
        }
        // 切换预警横幅：3s 内顶部大字报下一状态（比左侧小条醒目）
        const warnLeft = tide.timeToNext();
        if (warnLeft <= 3 && warnLeft > 0) {
            const nextName = tide.nextState() === 'high' ? '涨潮将至' : (tide.nextState() === 'low' ? '退潮将至' : '潮汐将平');
            const sig = nextName + Math.ceil(warnLeft);
            if (sig !== this.tideWarnSig) {
                this.tideWarnSig = sig;
                Ui.setText(this.tideWarn, `⚠ ${nextName} ${Math.ceil(warnLeft)}s`);
            }
            this.tideWarn.active = Math.floor(world.time * 3) % 2 === 0;
        } else if (this.tideWarn.active) {
            this.tideWarn.active = false;
            this.tideWarnSig = '';
        }
        if (this.tideText) {
            const name = tide.state === 'low' ? '退潮' : (tide.state === 'high' ? '涨潮' : '平潮');
            const sig = name + Math.ceil(tide.timeToNext());
            if (sig !== this.tideSig) {
                this.tideSig = sig;
                Ui.setText(this.tideText, name + ' ' + Math.ceil(tide.timeToNext()) + 's');
            }
        }
    }

    /** 翼能格：满槽亮、空槽暗、充能中半亮、振羽冷却整排灰（GDD 4.6.1）。 */
    private syncWing (world: World): void {
        const wing = world.wing;
        const max = wing.maxCells(world);
        const sig = max + '|' + wing.cells + '|' + (wing.cooldown > 0 ? 'cd' : '');
        if (sig !== this.wingSig) {
            this.wingSig = sig;
            this.wingLayer.removeAllChildren();
            this.wingCells = [];
            const vis = Screen.visible();
            const y = -vis.h / 2 + 56;
            for (let i = 0; i < max; i++) {
                const skin = i < wing.cells ? VIEW_SKINS.hudWingFull : VIEW_SKINS.hudWingEmpty;
                const asset = Res.assetBySkin(skin);
                const name = asset ? Res.firstFrameName(asset) : null;
                if (!name) continue;
                const node = Res.sprite(name, this.wingLayer, -vis.w / 2 + 44 + i * 52, y, 1);
                if (node) this.wingCells.push(node.getComponent(Sprite) as Sprite);
            }
        }
        // 充能进度：下一格按进度提亮；冷却中整排压暗
        for (let i = 0; i < this.wingCells.length; i++) {
            const sp = this.wingCells[i];
            if (wing.cooldown > 0) sp.color = new Color(120, 120, 120, 255);
            else if (i === wing.cells && wing.cells < max) {
                const v = Math.round(90 + 165 * wing.chargeRatio());
                sp.color = new Color(v, v, v, 255);
            } else sp.color = Color.WHITE;
        }
    }

    private xpRatio (world: World): number {
        const row = world.cfg.find<LevelRow>('level', String(world.stats.level));
        if (!row || row.xpNeed <= 0) return 1;
        const r = world.stats.xp / row.xpNeed;
        return r < 0 ? 0 : (r > 1 ? 1 : r);
    }

    /** 只在文字变了的时候才写 Label（每帧重设 string 会触发重新排版）。 */
    private setText (key: 'hp' | 'level' | 'time', node: Node, text: string): void {
        if (this.last[key] === text) return;
        this.last[key] = text;
        Ui.setText(node, text);
    }
}
