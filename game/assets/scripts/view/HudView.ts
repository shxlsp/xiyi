// HUD：血条 / 经验条 / 等级 / 计时与击杀 / 暂停按钮。
//
// 贴边用 Screen.visible() 的可见尺寸，不写死 1334——真机比例一变 HUD 仍在屏幕内。
// 血条 = 真实底框贴图 + 真实填充贴图（FILLED 裁切），洞的位置是实测值（ViewAssets.FRAME_HOLES）。
import { Node, Sprite } from 'cc';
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

    constructor (parent: Node, onPause?: () => void) {
        this.node = new Node('hud');
        parent.addChild(this.node);

        const vis = Screen.visible();
        const top = vis.h / 2;

        this.timeText = Ui.label('', { parent: this.node, x: 0, y: top - 22, size: 20, color: 0xe8f1f2 });
        this.hpFill = this.makeBar(this.node, VIEW_SKINS.hudHpFrame, VIEW_SKINS.fillHp, 0, top - 58);
        this.hpText = Ui.label('', { parent: this.node, x: 0, y: top - 58, size: 16, color: 0xffffff });
        this.expFill = this.makeBar(this.node, VIEW_SKINS.hudExpFrame, VIEW_SKINS.fillExp, 0, top - 94);

        // 潮主血条：名字 + 宽条，放在技能条下面
        this.bossNode = new Node('boss');
        this.node.addChild(this.bossNode);
        this.bossFill = this.makeBar(this.bossNode, VIEW_SKINS.hudBossFrame, VIEW_SKINS.fillBoss, 0, top - 252);
        this.bossText = Ui.label('', { parent: this.bossNode, x: 0, y: top - 252, size: 16, color: 0xffffff });
        this.bossNode.active = false;
        this.levelText = Ui.label('', { parent: this.node, x: -190, y: top - 94, size: 16, color: 0xffffff });

        // 技能图标条：主动一行、被动一行（列表变了才重建）
        this.skillLayer = new Node('skills');
        this.node.addChild(this.skillLayer);

        const pause = Res.assetBySkin(VIEW_SKINS.hudPause);
        const pauseName = pause ? Res.firstFrameName(pause) : null;
        if (pauseName) {
            const btn = Res.sprite(pauseName, this.node, vis.w / 2 - 48, top - 58, 1);
            if (btn && onPause) btn.on(Node.EventType.TOUCH_END, () => onPause());
        }
    }

    /** 底框 + 填充，返回填充的 Sprite（用 fillRange 表示比例）。 */
    private makeBar (parent: Node, frameSkin: string, fillSkin: string, x: number, y: number): Sprite {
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
        return sp;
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
