// 「時代の音」の音源。地域（文化圏）ごとの生成音楽を、先読みのスケジューラで少し先まで予約して鳴らす。
//
// - 地域が変わったら、古い地域の音を下げながら新しい地域の音を上げる（XFADE 秒のクロスフェード）。
// - 年は小節の頭ごとに読み直す（時代 → テンポ・密度・明るさ・合奏、その年の戦乱 → 低い太鼓、強い潮流 → 明るい和音）。
// - 毎フレームの処理はない。setInterval（120ms）で「1.2 秒先まで」の小節を予約するだけ。
// - 構成：地域ごとの bed（持続音）・inst（旋律）・hit（打楽器）のバス → クロスフェード用の gain →
//   残響（コードで作ったインパルス応答）と原音 → コンプレッサー → ウェーブシェイパー → 全体の音量。
// - OfflineAudioContext でも同じように動く（advance() を手で呼ぶ）。tools の試聴用 WAV の書き出しに使う。

import { curveAt, type Atlas, type HistEvent } from "../data";
import { click, drum, makeImpulse, midiHz, pad, pluck, bell, type Out } from "./instruments";
import { regionAt, isoPoint } from "./regions";
import { eraOf, hz, Melody, REGION_NAMES, STYLES, type Bar, type Mem, type Mood, type RegionId, type Style } from "./styles";

export { regionAt, REGION_NAMES };
export type { RegionId };

export const XFADE = 4;
const LOOKAHEAD = 1.2;
const TICK_MS = 120;
/** 全体の音量（地図を眺める邪魔をしない背景音） */
const MASTER = 0.55;

interface Group {
  style: Style;
  region: RegionId;
  variant: string;
  buses: { bed: GainNode; inst: GainNode; hit: GainNode };
  fade: GainNode;
  wet: GainNode;
  next: number;
  n: number;
  /** この時刻より後の小節は予約しない（フェードアウト中） */
  end: number;
  mem: Mem;
  rnd: () => number;
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WAR_RE = /戦争|戦い|会戦|侵攻|侵入|包囲|陥落|反乱|内戦|革命|蜂起|危機|恐慌|虐殺|遠征|征服|大戦|の乱|攻略|占領|滅亡|紛争|事変|襲撃|略奪|戦役|テロ/;

export interface EngineHost {
  atlas: Pick<Atlas, "events" | "movements" | "cities">;
  year(): number;
}

export class MusicEngine {
  readonly ctx: BaseAudioContext;
  private host: EngineHost;
  private groups: Group[] = [];
  private dry: GainNode;
  private reverb: ConvolverNode;
  private master: GainNode;
  private tickOut: Out;
  private timer = 0;
  private seed: number;
  private moodCache = new Map<number, Partial<Record<RegionId, Mood>>>();
  private warByYear: Map<number, HistEvent[]> | null = null;
  private mvRegions: Map<string, Set<RegionId>> | null = null;
  private on = true;

  constructor(ctx: BaseAudioContext, host: EngineHost, seed = Math.floor(Math.random() * 1e9)) {
    this.ctx = ctx;
    this.host = host;
    this.seed = seed;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -15;
    comp.knee.value = 10;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 1.15) / Math.tanh(1.15);
    }
    shaper.curve = curve;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.dry = ctx.createGain();
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = makeImpulse(ctx, 3.6, 0.022);
    const wetOut = ctx.createGain();
    wetOut.gain.value = 0.55;
    this.dry.connect(comp);
    this.reverb.connect(wetOut).connect(comp);
    comp.connect(shaper).connect(this.master).connect(ctx.destination);
    // 目盛り（ダイヤル）の音は地域とは別のバスで、残響を少しだけ
    const tick = ctx.createGain();
    tick.gain.value = 1;
    tick.connect(this.dry);
    const tickSend = ctx.createGain();
    tickSend.gain.value = 0.15;
    tick.connect(tickSend).connect(this.reverb);
    this.tickOut = { ctx, dest: tick };
  }

  /** 全体の音量を上げる／下げる（at の時刻から fade 秒で） */
  fadeMaster(on: boolean, at = this.ctx.currentTime, fade = on ? 1.5 : 0.5) {
    this.on = on;
    const g = this.master.gain;
    g.cancelScheduledValues(at);
    g.setValueAtTime(g.value, at);
    g.linearRampToValueAtTime(on ? MASTER : 0, at + fade);
  }

  /** 地域を変える（同じなら何もしない）。at：切り替えを始める時刻 */
  setRegion(region: RegionId, variant = "", at = this.ctx.currentTime) {
    const cur = this.groups[this.groups.length - 1];
    if (cur && cur.region === region && cur.variant === variant && cur.end === Infinity) return;
    if (cur && cur.region === region && cur.end === Infinity) {
      // 地域の中の違い（日本と中国など）だけなら、続けたまま音階・楽器だけを切り替える
      cur.variant = variant;
      return;
    }
    const first = !cur;
    for (const g of this.groups) {
      if (g.end !== Infinity) continue;
      for (const p of [g.fade.gain, g.wet.gain]) {
        p.cancelScheduledValues(at);
        p.setValueAtTime(p.value, at);
        p.linearRampToValueAtTime(0, at + XFADE);
      }
      g.end = at + XFADE;
    }
    const ctx = this.ctx;
    const style = STYLES[region];
    const fade = ctx.createGain();
    const wet = ctx.createGain();
    for (const p of [fade.gain, wet.gain]) {
      p.setValueAtTime(0, at);
      p.linearRampToValueAtTime(1, at + (first ? 1.5 : XFADE));
    }
    fade.connect(this.dry);
    wet.connect(this.reverb);
    const mk = (send: number) => {
      const b = ctx.createGain();
      b.gain.value = style.trim;
      b.connect(fade);
      const s = ctx.createGain();
      s.gain.value = send * style.reverb;
      b.connect(s).connect(wet);
      return b;
    };
    const buses = { bed: mk(0.6), inst: mk(0.42), hit: mk(0.22) };
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    this.groups.push({
      style,
      region,
      variant,
      buses,
      fade,
      wet,
      next: at + (first ? 0.05 : 0.25),
      n: 0,
      end: Infinity,
      mem: { mel: new Melody(), chord: 0, scale: [0, 2, 4, 5, 7, 9, 11], root: 50 },
      rnd: mulberry(this.seed),
    });
  }

  /** until の時刻までに始まる小節を予約する */
  advance(until: number) {
    const now = this.ctx.currentTime;
    for (const g of this.groups) {
      while (g.next < until && g.next < g.end) this.playBar(g);
    }
    // フェードアウトが終わって残響も消えた地域を外す
    this.groups = this.groups.filter((g) => {
      if (g.end + 5 > now) return true;
      g.fade.disconnect();
      g.wet.disconnect();
      return false;
    });
  }

  private playBar(g: Group) {
    const year = this.host.year();
    const era = eraOf(year);
    const mood = this.moodAt(year, g.region);
    const beat = g.style.step / era.tempo;
    const ctx = this.ctx;
    const b: Bar = {
      bed: { ctx, dest: g.buses.bed },
      inst: { ctx, dest: g.buses.inst },
      hit: { ctx, dest: g.buses.hit },
      t: g.next,
      n: g.n,
      beat,
      era,
      mood,
      rnd: g.rnd,
      mem: g.mem,
      variant: g.variant,
    };
    g.style.play(b);
    this.commonLayers(b, g.style.steps);
    g.n++;
    g.next += beat * g.style.steps;
  }

  /** どの地域にも共通の層：近現代の合奏、潮流の明るい和音、戦乱の低い太鼓 */
  private commonLayers(b: Bar, steps: number) {
    const { era, mood, mem: m, t, beat, rnd } = b;
    const bar = beat * steps;
    const harm = m.harm ?? m.scale;
    const chordHz = (base: number) => [0, 2, 4].map((k) => hz(harm, base, m.chord + k));
    if (era.ensemble > 0.05) {
      const e = era.ensemble;
      const bassHz = midiHz(m.root - 12 + harm[((m.chord % harm.length) + harm.length) % harm.length]);
      pluck(b.bed, t, bassHz, 0.09 * e, { wave: "triangle", decay: 1.6, bright: 0.4, detune: 2, body: 1 });
      if (rnd() < 0.6) pluck(b.bed, t + bar / 2, bassHz * (rnd() < 0.5 ? 1.5 : 1), 0.06 * e, { wave: "triangle", decay: 1.2, bright: 0.4, detune: 2, body: 1 });
      if (b.n % 2 === 0) pad(b.bed, t, chordHz(m.root), 0.028 * e, bar * 2, { wave: "sawtooth", cut: 800 + 500 * era.bright, attack: 0.9 });
    }
    if (mood.bright > 0.02) {
      const v = mood.bright;
      if (b.n % 2 === 0) pad(b.bed, t, [...chordHz(m.root + 12), hz(harm, m.root + 24, m.chord)], 0.03 * v, bar * 2, { wave: "sine", cut: 5000, attack: 1.4, detune: 4 });
      if (rnd() < 0.5 * v) {
        const f = hz(harm, m.root + 24, m.chord + [0, 2, 4][Math.floor(rnd() * 3)]);
        bell(b.inst, t + Math.floor(rnd() * steps) * beat, f, 0.035 * v, [[1, 1, 1], [2.01, 0.3, 0.5], [3.0, 0.12, 0.3]], 2.2);
      }
    }
    if (mood.war > 0) {
      const v = 0.34 * mood.war;
      drum(b.hit, t, v, { f0: 98, f1: 52, decay: 1.9, noise: 0.3, ncut: 420 });
      if (b.n % 2 === 1) drum(b.hit, t + bar / 2, v * 0.6, { f0: 98, f1: 52, decay: 1.4, noise: 0.2, ncut: 420 });
    }
  }

  // ---- その年・その地域の様子 ----

  private moodAt(year: number, region: RegionId): Mood {
    let c = this.moodCache.get(year);
    if (!c) {
      if (this.moodCache.size > 64) this.moodCache.clear();
      c = this.computeMood(year);
      this.moodCache.set(year, c);
    }
    return c[region] ?? { war: 0, bright: 0 };
  }

  private computeMood(year: number): Partial<Record<RegionId, Mood>> {
    const atlas = this.host.atlas;
    const out: Partial<Record<RegionId, Mood>> = {};
    const get = (r: RegionId) => (out[r] ??= { war: 0, bright: 0 });
    if (!this.warByYear) {
      this.warByYear = new Map();
      for (const e of atlas.events) {
        if (e.importance !== 1 || !WAR_RE.test(e.title)) continue;
        const l = this.warByYear.get(e.year) ?? [];
        l.push(e);
        this.warByYear.set(e.year, l);
      }
    }
    for (const e of this.warByYear.get(year) ?? []) {
      const regs = new Set((e.pts ?? []).map(([lon, lat]) => regionAt(lon, lat, year).region));
      for (const r of regs) get(r).war = 1;
    }
    // 潮流：最盛期（強さ 0.85 以上）にある潮流が、その文化圏でいくつ重なっているか（2.5 個ぶんで最大）
    const mvr = this.movementRegions();
    const score: Partial<Record<RegionId, number>> = {};
    for (const m of atlas.movements ?? []) {
      const v = curveAt(m.curve, year);
      if (v < 0.85) continue;
      for (const r of mvr.get(m.id) ?? []) score[r] = (score[r] ?? 0) + (v - 0.85) / 0.15;
    }
    for (const [r, s] of Object.entries(score) as [RegionId, number][]) if (s >= 0.4) get(r).bright = Math.min(1, s / 2.5);
    return out;
  }

  /** 潮流 → その潮流が起きた文化圏（関係する政体の首都・地域の国・出来事の場所から） */
  private movementRegions(): Map<string, Set<RegionId>> {
    if (this.mvRegions) return this.mvRegions;
    const atlas = this.host.atlas;
    const capital = new Map<string, [number, number]>();
    for (const c of atlas.cities) for (const k of c.capital ?? []) if (!capital.has(k.polity)) capital.set(k.polity, [c.lon, c.lat]);
    const evPts = new Map<string, [number, number][]>();
    for (const e of atlas.events) if (e.pts?.length) evPts.set(e.title, e.pts);
    const res = new Map<string, Set<RegionId>>();
    for (const m of atlas.movements ?? []) {
      const pts: [number, number][] = [];
      // 中心（center）の広がりがあれば、それだけで決める（周辺へ伝わった先は数えない）
      const core = m.spread.some((s) => s.center) ? m.spread.filter((s) => s.center) : m.spread;
      for (const s of core) {
        for (const p of s.polities) {
          const c = capital.get(p);
          if (c) pts.push(c);
        }
        for (const r of s.regions) {
          const iso = /^(?:iso|adm1|adm2):([A-Z]{3})/.exec(r)?.[1];
          const p = iso && isoPoint(iso);
          if (p) pts.push(p);
        }
      }
      for (const t of m.events ?? []) pts.push(...(evPts.get(t) ?? []).slice(0, 2));
      res.set(m.id, new Set(pts.map(([lon, lat]) => regionAt(lon, lat).region)));
    }
    this.mvRegions = res;
    return res;
  }

  // ---- 実時間で鳴らす（AudioContext のとき） ----

  start() {
    if (this.timer) return;
    const run = () => this.advance(this.ctx.currentTime + LOOKAHEAD);
    run();
    this.timer = window.setInterval(run, TICK_MS);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = 0;
  }

  /** 年のダイヤルの目盛りの音（節目では強く） */
  tick(milestone: boolean) {
    if (!this.on) return;
    const t = this.ctx.currentTime + 0.005;
    const j = 1 + (Math.random() - 0.5) * 0.08;
    if (milestone) {
      click(this.tickOut, t, 0.16, [1480 * j, 2270 * j], 0.09);
      bell(this.tickOut, t, 740 * j, 0.05, [[1, 1, 1], [2.76, 0.3, 0.5]], 0.9);
    } else click(this.tickOut, t, 0.06, [2270 * j], 0.035);
  }
}
