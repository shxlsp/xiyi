// 音效系统（第三包）+ 程序化 BGM（第四包）：WebAudio 合成，零音频资产依赖。
//
// Sato 试玩反馈「没有音效、纯特效反馈差」。
// BGM（第四包）：噪声海浪层（低通 + LFO 起伏）+ 柔和 pad 和弦循环，克制低音量不抢戏；
// 菜单/战斗用 setBgmIntensity 调强度，首次交互后启动，页面隐藏暂停。
// 设计取向：水 / 潮汐主题，低通柔和、起音不刺耳；每个音效参数集中在 SOUNDS 表可调。
// 浏览器自动播放策略：AudioContext 懒初始化，首次用户交互（unlock）后才创建/resume；
// 未解锁时 play() 静默丢弃，不报错、不排队。
// 防爆音：同类音效节流（minInterval）+ 全局并发上限（maxVoices）。
// domain 不感知音频：view/Game 订阅领域事件后调 audio.play(name)。

import { resolveHitCategory } from '../data/tables';

export type SoundName =
    | 'uiClick' | 'playerHurt' | 'hitEnemy' | 'kill' | 'eliteKill' | 'bossKill'
    | 'levelUp' | 'cardOffer' | 'cardRare' | 'cardChoose'
    | 'wingFlap' | 'tideWarn' | 'tideChange'
    | 'campfireHeal' | 'campfireOut' | 'campfireRelight'
    | 'bossWarn' | 'bossPhase' | 'pickupXp' | 'pickupHeal';

interface ToneStep {
    /** 起始频率 Hz */
    freq: number;
    /** 结束频率 Hz（滑音），缺省 = freq */
    freqEnd?: number;
    type: OscillatorType;
    /** 相对开始的延迟（秒） */
    delay?: number;
    dur: number;
    gain: number;
}

interface NoiseStep {
    delay?: number;
    dur: number;
    gain: number;
    /** 低通截止频率起止（Hz），做水声/呼啸的扫频 */
    lpFrom: number;
    lpTo: number;
}

interface SoundDef {
    tones?: ToneStep[];
    noises?: NoiseStep[];
    /** 同类音效最小间隔（秒），防密集触发爆音 */
    minInterval: number;
}

/** 音效参数表（试听后改这里的数字即可调音色/音量，不用改逻辑） */
const SOUNDS: { [K in SoundName]: SoundDef } = {
    uiClick: { minInterval: 0.05, tones: [{ freq: 660, freqEnd: 880, type: 'sine', dur: 0.07, gain: 0.12 }] },
    playerHurt: {
        minInterval: 0.15,
        tones: [{ freq: 170, freqEnd: 75, type: 'triangle', dur: 0.18, gain: 0.32 }],
        noises: [{ dur: 0.12, gain: 0.16, lpFrom: 900, lpTo: 300 }],
    },
    hitEnemy: { minInterval: 0.06, noises: [{ dur: 0.04, gain: 0.05, lpFrom: 3200, lpTo: 1800 }] },
    kill: {
        minInterval: 0.07,
        tones: [{ freq: 520, freqEnd: 170, type: 'sine', dur: 0.14, gain: 0.16 }],
        noises: [{ dur: 0.1, gain: 0.08, lpFrom: 1400, lpTo: 500 }],
    },
    eliteKill: {
        minInterval: 0.2,
        tones: [
            { freq: 440, freqEnd: 150, type: 'sine', dur: 0.22, gain: 0.22 },
            { freq: 880, type: 'sine', delay: 0.06, dur: 0.25, gain: 0.1 },
        ],
        noises: [{ dur: 0.16, gain: 0.12, lpFrom: 1600, lpTo: 400 }],
    },
    bossKill: {
        minInterval: 0.5,
        tones: [
            { freq: 330, freqEnd: 90, type: 'triangle', dur: 0.5, gain: 0.3 },
            { freq: 523, type: 'sine', delay: 0.12, dur: 0.4, gain: 0.14 },
            { freq: 784, type: 'sine', delay: 0.24, dur: 0.5, gain: 0.12 },
        ],
        noises: [{ dur: 0.4, gain: 0.14, lpFrom: 1200, lpTo: 250 }],
    },
    levelUp: {
        minInterval: 0.3,
        tones: [
            { freq: 523, type: 'sine', dur: 0.16, gain: 0.14 },
            { freq: 659, type: 'sine', delay: 0.09, dur: 0.16, gain: 0.14 },
            { freq: 784, type: 'sine', delay: 0.18, dur: 0.28, gain: 0.16 },
        ],
    },
    cardOffer: {
        minInterval: 0.3,
        tones: [
            { freq: 880, type: 'sine', dur: 0.2, gain: 0.09 },
            { freq: 1175, type: 'sine', delay: 0.1, dur: 0.3, gain: 0.08 },
        ],
    },
    cardRare: {
        minInterval: 0.3,
        tones: [
            { freq: 784, type: 'sine', dur: 0.18, gain: 0.12 },
            { freq: 988, type: 'sine', delay: 0.08, dur: 0.18, gain: 0.12 },
            { freq: 1319, type: 'sine', delay: 0.16, dur: 0.4, gain: 0.13 },
            { freq: 1976, type: 'sine', delay: 0.24, dur: 0.45, gain: 0.06 },
        ],
    },
    cardChoose: { minInterval: 0.1, tones: [{ freq: 740, freqEnd: 990, type: 'sine', dur: 0.12, gain: 0.14 }] },
    wingFlap: {
        minInterval: 0.25,
        tones: [{ freq: 300, freqEnd: 720, type: 'sine', dur: 0.22, gain: 0.1 }],
        noises: [{ dur: 0.24, gain: 0.14, lpFrom: 500, lpTo: 2400 }],
    },
    tideWarn: {
        minInterval: 1,
        tones: [
            { freq: 392, type: 'sine', dur: 0.5, gain: 0.13 },
            { freq: 392, type: 'sine', delay: 0.55, dur: 0.6, gain: 0.13 },
        ],
    },
    tideChange: {
        minInterval: 1,
        noises: [{ dur: 1.1, gain: 0.13, lpFrom: 350, lpTo: 1100 }],
        tones: [{ freq: 196, freqEnd: 262, type: 'sine', dur: 0.9, gain: 0.07 }],
    },
    campfireHeal: {
        minInterval: 0.6,
        noises: [
            { dur: 0.05, gain: 0.05, lpFrom: 2600, lpTo: 1600 },
            { delay: 0.14, dur: 0.04, gain: 0.04, lpFrom: 3000, lpTo: 1800 },
            { delay: 0.3, dur: 0.05, gain: 0.045, lpFrom: 2400, lpTo: 1400 },
        ],
        tones: [{ freq: 523, type: 'sine', dur: 0.35, gain: 0.035 }],
    },
    campfireOut: {
        minInterval: 0.5,
        tones: [{ freq: 440, freqEnd: 180, type: 'sine', dur: 0.45, gain: 0.11 }],
        noises: [{ dur: 0.4, gain: 0.06, lpFrom: 1800, lpTo: 300 }],
    },
    campfireRelight: {
        minInterval: 0.5,
        tones: [{ freq: 330, freqEnd: 660, type: 'sine', dur: 0.35, gain: 0.1 }],
        noises: [{ dur: 0.3, gain: 0.07, lpFrom: 600, lpTo: 2200 }],
    },
    bossWarn: {
        minInterval: 0.8,
        tones: [
            { freq: 92, type: 'sine', dur: 0.45, gain: 0.34 },
            { freq: 138, type: 'triangle', dur: 0.4, gain: 0.14 },
        ],
    },
    bossPhase: {
        minInterval: 0.8,
        tones: [
            { freq: 78, type: 'sine', dur: 0.6, gain: 0.38 },
            { freq: 156, type: 'triangle', delay: 0.08, dur: 0.45, gain: 0.16 },
        ],
        noises: [{ dur: 0.35, gain: 0.1, lpFrom: 900, lpTo: 250 }],
    },
    pickupXp: { minInterval: 0.09, tones: [{ freq: 990, freqEnd: 1320, type: 'sine', dur: 0.06, gain: 0.045 }] },
    pickupHeal: { minInterval: 0.2, tones: [{ freq: 587, freqEnd: 880, type: 'sine', dur: 0.18, gain: 0.11 }] },
};

const MAX_VOICES = 12;

/** 受击音效配置（core.json audio.hitRecipes / skillHitSound，第八包组合音效） */
export interface HitSoundConfig {
    hitRecipes: { [category: string]: { minInterval: number; layers: any[] } };
    skillHitSound: { [source: string]: string };
}


/** BGM pad 和弦进行（A 小调氛围：Am9 → Fmaj7 → Cmaj9 → Gadd9），频率 Hz，8 秒一和弦慢攻慢放。 */
const BGM_CHORDS: number[][] = [
    [110.0, 164.81, 261.63, 493.88],
    [87.31, 174.61, 220.0, 329.63],
    [130.81, 196.0, 261.63, 392.0],
    [98.0, 146.83, 246.94, 392.0],
];
const BGM_CHORD_SEC = 8;

/** 设置页音频部分的结构（与 meta/Save.Settings 对应字段同形，core 不反向依赖 meta）。 */
export interface AudioSettings {
    sfxOn: boolean;
    sfxVolume: number;
    bgmOn: boolean;
    bgmVolume: number;
}

class AudioService {
    private ctx: AudioContext | null = null;
    /** 音效总线增益（设置 sfxOn/sfxVolume 控制） */
    private master: GainNode | null = null;
    /** 公共低通总线：音效与 BGM 都过它再进 destination */
    private bus: BiquadFilterNode | null = null;
    private noiseBuf: AudioBuffer | null = null;
    private volume = 0.8;
    private muted = false;
    // ── BGM（第四包）──
    private bgmGain: GainNode | null = null;
    private waveGain: GainNode | null = null;
    private waveLfo: OscillatorNode | null = null;
    private padGain: GainNode | null = null;
    private bgmOn = true;
    private bgmVolume = 0.5;
    /** BGM 强度 0~1：菜单约 0.25，战斗 1 */
    private bgmIntensity = 0.25;
    private bgmStarted = false;
    private padTimer: any = null;
    private chordIdx = 0;
    private visibilityHooked = false;
    private voices = 0;
    private lastPlay: { [name: string]: number } = {};
    private hitCfg: HitSoundConfig | null = null;

    /** 配置主音量（core.json audio.masterVolume），启动时调一次。 */
    init (masterVolume: number): void {
        this.volume = Math.max(0, Math.min(1, masterVolume));
        if (this.master && this.ctx) {
            this.master.gain.setValueAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime);
        }
    }

    /** 注入受击音效配方（启动时从 core.json audio 传入）。 */
    initHitSounds (cfg: HitSoundConfig): void {
        this.hitCfg = cfg;
    }

    /**
     * 组合受击音效（第八包）：按来源技能分类，叠加配方里的基础层
     * （冲击噪声/水花/音调/尾音）。同类节流 + 全局并发上限防爆音；
     * intensity>1（暴击/精英/Boss）放大增益，封顶 1.8。
     */
    playHit (source: string, intensity: number = 1): void {
        const ctx = this.ctx;
        if (!ctx || !this.master || this.muted || !this.hitCfg) return;
        const cat = resolveHitCategory(this.hitCfg, source || '');
        const recipe = this.hitCfg.hitRecipes[cat];
        if (!recipe) return;
        const now = ctx.currentTime;
        const key = 'hit:' + cat;
        if (now - (this.lastPlay[key] || -1e9) < recipe.minInterval) return;
        if (this.voices >= MAX_VOICES) return;
        this.lastPlay[key] = now;
        const scale = Math.max(0.4, Math.min(1.8, intensity));
        try {
            for (let i = 0; i < recipe.layers.length; i++) {
                const l = recipe.layers[i];
                if (l.kind === 'tone') {
                    this.tone({
                        freq: l.freq || 440, freqEnd: l.freqEnd,
                        type: (l.type || 'sine') as OscillatorType,
                        delay: l.delay || 0, dur: l.dur, gain: l.gain * scale,
                    }, now);
                } else {
                    this.noise({
                        delay: l.delay || 0, dur: l.dur, gain: l.gain * scale,
                        lpFrom: l.lpFrom || 2000, lpTo: l.lpTo || 800,
                    }, now);
                }
            }
        } catch (e) {
            // 合成失败不影响游戏
        }
    }

    setMuted (muted: boolean): void {
        this.muted = muted;
        if (this.master && this.ctx) {
            this.master.gain.setValueAtTime(muted ? 0 : this.volume, this.ctx.currentTime);
        }
    }

    isMuted (): boolean {
        return this.muted;
    }

    /** 设置页 / 启动时一次性应用音频设置（音效与 BGM 各自开关+音量）。 */
    applyAudioSettings (s: AudioSettings): void {
        this.volume = Math.max(0, Math.min(1, s.sfxVolume));
        this.setMuted(!s.sfxOn);
        this.bgmVolume = Math.max(0, Math.min(1, s.bgmVolume));
        this.bgmOn = s.bgmOn;
        this.applyBgmGain();
        if (this.bgmOn) this.maybeStartBgm();
    }

    /** BGM 强度（菜单 0.25 / 战斗 1）：平滑过渡海浪与 pad 音量、浪涌频率。 */
    setBgmIntensity (v: number): void {
        this.bgmIntensity = Math.max(0, Math.min(1, v));
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        if (this.waveGain) {
            this.waveGain.gain.cancelScheduledValues(t);
            this.waveGain.gain.linearRampToValueAtTime(this.waveLevel(), t + 1.5);
        }
        if (this.padGain) {
            this.padGain.gain.cancelScheduledValues(t);
            this.padGain.gain.linearRampToValueAtTime(this.padLevel(), t + 1.5);
        }
        if (this.waveLfo) {
            this.waveLfo.frequency.cancelScheduledValues(t);
            this.waveLfo.frequency.linearRampToValueAtTime(0.07 + 0.06 * this.bgmIntensity, t + 1.5);
        }
    }

    private waveLevel (): number {
        return 0.035 + 0.05 * this.bgmIntensity;
    }

    private padLevel (): number {
        return 0.5 + 0.5 * this.bgmIntensity;
    }

    private applyBgmGain (): void {
        if (!this.bgmGain || !this.ctx) return;
        const t = this.ctx.currentTime;
        this.bgmGain.gain.cancelScheduledValues(t);
        this.bgmGain.gain.linearRampToValueAtTime(this.bgmOn ? this.bgmVolume * 0.9 : 0, t + 0.4);
    }

    /**
     * 首次用户交互时调用（点击/触摸）：创建并 resume AudioContext。
     * 无 WebAudio 环境（无头/旧浏览器）静默降级，play() 全部 no-op。
     */
    unlock (): void {
        try {
            if (!this.ctx) {
                const AC = (globalThis as any).AudioContext || (globalThis as any).webkitAudioContext;
                if (!AC) return;
                this.ctx = new AC() as AudioContext;
                // 总线低通：整体柔和，水主题不刺耳；音效与 BGM 两条增益分别进总线
                const lp = this.ctx.createBiquadFilter();
                lp.type = 'lowpass';
                lp.frequency.value = 6500;
                lp.connect(this.ctx.destination);
                this.bus = lp;
                this.master = this.ctx.createGain();
                this.master.gain.value = this.muted ? 0 : this.volume;
                this.master.connect(lp);
                this.bgmGain = this.ctx.createGain();
                this.bgmGain.gain.value = this.bgmOn ? this.bgmVolume * 0.9 : 0;
                this.bgmGain.connect(lp);
                this.hookVisibility();
                // 预生成 1s 白噪声缓冲，噪声类音效共用
                const len = this.ctx.sampleRate;
                this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
                const data = this.noiseBuf.getChannelData(0);
                let seed = 22222;
                for (let i = 0; i < len; i++) {
                    seed = (seed * 1664525 + 1013904223) >>> 0;
                    data[i] = seed / 2147483648 - 1;
                }
            }
            if (this.ctx.state === 'suspended') void this.ctx.resume();
            this.maybeStartBgm();
        } catch (e) {
            this.ctx = null;
        }
    }

    play (name: SoundName): void {
        const ctx = this.ctx;
        if (!ctx || !this.master || this.muted) return;
        const def = SOUNDS[name];
        if (!def) return;
        const now = ctx.currentTime;
        if (now - (this.lastPlay[name] || -1e9) < def.minInterval) return;
        if (this.voices >= MAX_VOICES) return;
        this.lastPlay[name] = now;
        try {
            if (def.tones) {
                for (let i = 0; i < def.tones.length; i++) this.tone(def.tones[i], now);
            }
            if (def.noises) {
                for (let i = 0; i < def.noises.length; i++) this.noise(def.noises[i], now);
            }
        } catch (e) {
            // 合成失败不影响游戏
        }
    }

    // ───────── BGM（第四包：海浪 + pad，克制不抢戏）─────────

    /** 页面隐藏暂停整个 AudioContext（BGM 与音效一起停），回到前台恢复。 */
    private hookVisibility (): void {
        if (this.visibilityHooked) return;
        const doc = (globalThis as any).document;
        if (!doc || !doc.addEventListener) return;
        this.visibilityHooked = true;
        doc.addEventListener('visibilitychange', () => {
            if (!this.ctx) return;
            if (doc.hidden) void this.ctx.suspend();
            else void this.ctx.resume();
        });
    }

    /** 首次交互（unlock 后）且 BGM 开关开时启动；只启动一次，之后靠增益控制开关。 */
    private maybeStartBgm (): void {
        const ctx = this.ctx;
        if (!ctx || !this.bgmGain || this.bgmStarted) return;
        this.bgmStarted = true;
        try {
            this.startWaves(ctx);
            this.padGain = ctx.createGain();
            this.padGain.gain.value = this.padLevel();
            this.padGain.connect(this.bgmGain);
            this.scheduleChord();
            this.padTimer = setInterval(() => this.scheduleChord(), BGM_CHORD_SEC * 1000);
        } catch (e) {
            // BGM 合成失败不影响游戏与音效
            this.bgmStarted = false;
        }
    }

    /** 海浪层：4 秒粉化噪声循环 → 低通（截止频率被慢 LFO 推着扫）→ 音量被 LFO 做浪涌起伏。 */
    private startWaves (ctx: AudioContext): void {
        const len = ctx.sampleRate * 4;
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        let seed = 987654321;
        let last = 0;
        for (let i = 0; i < len; i++) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const white = seed / 2147483648 - 1;
            // 一阶低通粉化：海浪声的主体是低频隆隆，不要白噪声的嘶声
            last = last * 0.96 + white * 0.04;
            data[i] = last * 6;
        }
        // 循环接缝淡化，避免每 4 秒一下咔哒
        const fade = Math.floor(ctx.sampleRate * 0.25);
        for (let i = 0; i < fade; i++) {
            const k = i / fade;
            data[i] = data[i] * k + data[len - fade + i] * (1 - k);
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 420;
        lp.Q.value = 0.4;
        this.waveGain = ctx.createGain();
        this.waveGain.gain.value = this.waveLevel();
        src.connect(lp);
        lp.connect(this.waveGain);
        this.waveGain.connect(this.bgmGain as GainNode);
        // 浪涌 LFO：音量起伏（周期约 8~14 秒随强度变化）
        this.waveLfo = ctx.createOscillator();
        this.waveLfo.type = 'sine';
        this.waveLfo.frequency.value = 0.07 + 0.06 * this.bgmIntensity;
        const lfoDepth = ctx.createGain();
        lfoDepth.gain.value = 0.022;
        this.waveLfo.connect(lfoDepth);
        lfoDepth.connect(this.waveGain.gain);
        // 截止频率 LFO：浪头近时更亮、退时更闷
        const lpLfo = ctx.createOscillator();
        lpLfo.type = 'sine';
        lpLfo.frequency.value = 0.05;
        const lpDepth = ctx.createGain();
        lpDepth.gain.value = 170;
        lpLfo.connect(lpDepth);
        lpDepth.connect(lp.frequency);
        src.start();
        this.waveLfo.start();
        lpLfo.start();
    }

    /** pad 和弦：每音两个微失谐正弦，慢 attack（2.5s）慢 release，与下一和弦交叉淡化。 */
    private scheduleChord (): void {
        const ctx = this.ctx;
        if (!ctx || !this.padGain) return;
        const chord = BGM_CHORDS[this.chordIdx % BGM_CHORDS.length];
        this.chordIdx++;
        const t0 = ctx.currentTime;
        const dur = BGM_CHORD_SEC + 2.5;
        try {
            for (let i = 0; i < chord.length; i++) {
                const peak = i === 0 ? 0.045 : 0.028;
                for (let d = 0; d < 2; d++) {
                    const osc = ctx.createOscillator();
                    osc.type = 'sine';
                    osc.frequency.value = chord[i];
                    osc.detune.value = d === 0 ? -4 : 4;
                    const g = ctx.createGain();
                    g.gain.setValueAtTime(0.0001, t0);
                    g.gain.exponentialRampToValueAtTime(peak, t0 + 2.5);
                    g.gain.setValueAtTime(peak, t0 + BGM_CHORD_SEC - 0.5);
                    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
                    osc.connect(g);
                    g.connect(this.padGain);
                    osc.start(t0);
                    osc.stop(t0 + dur + 0.1);
                }
            }
        } catch (e) {
            // 单和弦失败跳过，下一轮继续
        }
    }

    private tone (s: ToneStep, now: number): void {
        const ctx = this.ctx as AudioContext;
        const t0 = now + (s.delay || 0);
        const osc = ctx.createOscillator();
        osc.type = s.type;
        osc.frequency.setValueAtTime(s.freq, t0);
        if (s.freqEnd && s.freqEnd !== s.freq) {
            osc.frequency.exponentialRampToValueAtTime(Math.max(20, s.freqEnd), t0 + s.dur);
        }
        const g = ctx.createGain();
        // 柔和起音（8ms）+ 指数衰减，避免咔哒声
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(s.gain, t0 + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + s.dur);
        osc.connect(g);
        g.connect(this.master as GainNode);
        this.voices++;
        osc.onended = () => { this.voices--; };
        osc.start(t0);
        osc.stop(t0 + s.dur + 0.02);
    }

    private noise (s: NoiseStep, now: number): void {
        const ctx = this.ctx as AudioContext;
        if (!this.noiseBuf) return;
        const t0 = now + (s.delay || 0);
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        src.loop = true;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(s.lpFrom, t0);
        lp.frequency.exponentialRampToValueAtTime(Math.max(40, s.lpTo), t0 + s.dur);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(s.gain, t0 + Math.min(0.05, s.dur * 0.3));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + s.dur);
        src.connect(lp);
        lp.connect(g);
        g.connect(this.master as GainNode);
        this.voices++;
        src.onended = () => { this.voices--; };
        src.start(t0);
        src.stop(t0 + s.dur + 0.02);
    }
}

/** 全局单例：Game 启动 init + 首次交互 unlock，view/Game 事件处 play。 */
export const audio = new AudioService();
