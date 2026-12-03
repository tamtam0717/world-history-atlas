// 地域（文化圏）ごとの音楽。どれも「1小節ずつ、その場で作る」生成音楽で、同じ繰り返しにならない。
//
// それぞれの文化をなぞった戯画にならないよう、音階・拍子・楽器の組み合わせだけを借りて、
// 静かな背景音楽（地図を眺める邪魔をしない音量・密度）にしている。

import { bell, click, drone, drum, flute, midiHz, pad, pluck, shaker, voice, type Out } from "./instruments";

export type RegionId = "west" | "east" | "islam" | "south" | "eastasia" | "sea" | "africa" | "americas" | "oceania";

export const REGION_NAMES: Record<RegionId, string> = {
  west: "西ヨーロッパ",
  east: "東欧・ロシア",
  islam: "イスラーム世界",
  south: "南アジア",
  eastasia: "東アジア",
  sea: "東南アジア",
  africa: "サハラ以南アフリカ",
  americas: "南北アメリカ",
  oceania: "オセアニア",
};

/** 時代の性格（年から決める。テンポ・密度・明るさ・合奏の厚み） */
export interface Era {
  year: number;
  tempo: number;
  density: number;
  bright: number;
  /** 0〜1：近現代の合奏（低音と弦の和音）の厚み */
  ensemble: number;
}

export function eraOf(year: number): Era {
  const x = Math.min(1, Math.max(0, (year - 476) / (2026 - 476)));
  return {
    year,
    tempo: 0.9 + 0.18 * x,
    density: 0.5 + 0.4 * x,
    bright: 0.6 + 0.4 * x,
    ensemble: Math.min(1, Math.max(0, (year - 1860) / 110)),
  };
}

/** その年・その地域の様子（戦乱 → 低い太鼓、強い潮流 → 明るい和音の層） */
export interface Mood {
  war: number;
  bright: number;
}

export interface Bar {
  bed: Out;
  inst: Out;
  hit: Out;
  /** 小節の始まり（秒） */
  t: number;
  /** 何小節目か（0 から） */
  n: number;
  /** 1 刻みの長さ（秒） */
  beat: number;
  era: Era;
  mood: Mood;
  rnd: () => number;
  mem: Mem;
  /** 地域の中の違い（japan・australia・north など） */
  variant: string;
}

/** 地域ごとの記憶（旋律の位置・和音・オスティナート） */
export interface Mem {
  mel: Melody;
  /** 今の和音の根音（音階の度数）。共通の層（合奏・明るい和音）が使う */
  chord: number;
  scale: number[];
  root: number;
  /** 和音を作る音階（旋律の音階と違うとき。省略時は scale） */
  harm?: number[];
  [k: string]: unknown;
}

export interface Style {
  id: RegionId;
  /** 1 刻みの基本の長さ（秒）。時代のテンポで割る */
  step: number;
  steps: number;
  /** 残響の量 */
  reverb: number;
  /** 地域どうしの音量をそろえる係数 */
  trim: number;
  play(b: Bar): void;
}

// ---- 旋律の生成（音階の度数の上をなめらかに歩き、句の終わりで主音・属音に落ち着く） ----

export class Melody {
  deg = 0;
  left = 0;
  rest = 0;
  constructor(
    public lo = -2,
    public hi = 9,
  ) {}
  /** 次の音の度数。休みなら null */
  next(rnd: () => number, len: number, restP = 0.25): number | null {
    if (this.rest > 0) {
      this.rest--;
      return null;
    }
    if (this.left <= 0) {
      this.left = 4 + Math.floor(rnd() * 5);
      if (rnd() < restP) {
        this.rest = 1 + Math.floor(rnd() * 2);
        return null;
      }
    }
    this.left--;
    if (this.left === 0) {
      // 句の終わり：近い安定音（主音・5度）へ
      const stable = [0, Math.round(len * 0.6), len, -len + Math.round(len * 0.6)];
      let best = 0;
      for (const s of stable) if (Math.abs(s - this.deg) < Math.abs(best - this.deg)) best = s;
      this.deg = best;
      return this.deg;
    }
    const r = rnd();
    let d = r < 0.32 ? 1 : r < 0.64 ? -1 : r < 0.76 ? 2 : r < 0.88 ? -2 : r < 0.94 ? 0 : r < 0.97 ? 3 : -3;
    // 音域の中ほどへ戻ろうとする
    const mid = (this.lo + this.hi) / 2;
    if (this.deg > mid + 2 && d > 0 && rnd() < 0.5) d = -d;
    if (this.deg < mid - 2 && d < 0 && rnd() < 0.5) d = -d;
    this.deg = Math.max(this.lo, Math.min(this.hi, this.deg + d));
    return this.deg;
  }
}

/** 度数 → MIDI の音高（小数は微分音） */
export function pitch(scale: number[], root: number, deg: number): number {
  const len = scale.length;
  const oct = Math.floor(deg / len);
  return root + 12 * oct + scale[((deg % len) + len) % len];
}
export const hz = (scale: number[], root: number, deg: number) => midiHz(pitch(scale, root, deg));

const pick = <T>(rnd: () => number, xs: T[]): T => xs[Math.floor(rnd() * xs.length) % xs.length];

/** 音階と根音を決めて記憶に入れる */
function setKey(m: Mem, scale: number[], root: number) {
  m.scale = scale;
  m.root = root;
}

// ---- 西ヨーロッパ：中世は旋法の聖歌と鐘、のちにオルガン・リュート、近代は弦とピアノ ----

const CHURCH_BELL: [number, number, number][] = [
  [0.5, 0.55, 1.5],
  [1, 1, 1],
  [1.19, 0.45, 0.8],
  [1.5, 0.3, 0.7],
  [2, 0.35, 0.55],
  [2.66, 0.15, 0.4],
];
const PROGS = [
  [0, 3, 4, 0],
  [0, 5, 3, 4],
  [0, 4, 5, 3],
  [5, 3, 0, 4],
  [0, 3, 0, 4],
];

const west: Style = {
  id: "west",
  step: 0.42,
  steps: 8,
  reverb: 1.15,
  trim: 0.71,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const y = era.year;
    const chant = y < 1450;
    if (chant) setKey(m, [0, 2, 3, 5, 7, 9, 10], 50);
    else setKey(m, y < 1650 && b.n % 32 >= 16 ? [0, 2, 3, 5, 7, 9, 10] : [0, 2, 4, 5, 7, 9, 11], 48);
    const { scale, root } = m;
    if (b.n % 4 === 0) m.prog = pick(rnd, PROGS);
    m.chord = chant ? 0 : (m.prog as number[])[b.n % 4];
    const bar = beat * 8;
    if (chant) {
      // 聖歌：オルガン風の持続音（主音と5度）＋ 単旋律
      if (b.n % 2 === 0) pad(b.bed, t, [midiHz(root - 12), midiHz(root - 5)], 0.05, bar * 2, { wave: "triangle", cut: 700 });
      for (let s = 0; s < 8; s += 2) {
        if (rnd() > 0.55 + era.density * 0.4) continue;
        const d = m.mel.next(rnd, scale.length, 0.3);
        if (d === null) continue;
        const long = s % 4 === 0 && rnd() < 0.4;
        voice(b.inst, t + s * beat, hz(scale, root, d), 0.11, beat * (long ? 3.6 : 1.8), b.n % 8 < 4 ? "o" : "a");
      }
      if (b.n % 8 === 0 && rnd() < 0.8) bell(b.bed, t, midiHz(root - 2), 0.09, CHURCH_BELL, 5.5);
      return;
    }
    // ルネサンス〜：和音（オルガン → 弦）、分散和音（リュート → ピアノ）、旋律（リコーダー）
    const c = m.chord;
    const chordHz = [0, 2, 4].map((k) => hz(scale, root, c + k));
    const organ = y < 1760;
    pad(b.bed, t, chordHz, organ ? 0.018 : 0.026, bar, organ ? { wave: "square", cut: 900, attack: 0.25 } : { wave: "sawtooth", cut: 1100, attack: 0.6 });
    const piano = y >= 1760;
    for (let s = 0; s < 8; s++) {
      if (rnd() > era.density * (s % 2 ? 0.55 : 0.9)) continue;
      const k = [0, 2, 4, 7][(s + b.n) % 4];
      const f = hz(scale, root, c + k);
      if (piano) {
        pluck(b.inst, t + s * beat, f, 0.055, { wave: "triangle", decay: 1.8, bright: 0.7, detune: 2 });
        bell(b.inst, t + s * beat, f, 0.025, [[2, 1, 0.5]], 1);
      } else pluck(b.inst, t + s * beat, f, 0.045, { decay: 1.1, bright: 0.55, detune: 5 });
    }
    for (let s = 0; s < 8; s += 2) {
      const d = m.mel.next(rnd, scale.length, 0.35);
      if (d === null || rnd() > 0.5 + era.density * 0.4) continue;
      flute(b.inst, t + s * beat, hz(scale, root, d + 7), 0.06, beat * (rnd() < 0.3 ? 3.6 : 1.7), { breath: 0.18, vib: 0.005 });
    }
    if (b.n % 16 === 0 && rnd() < 0.6) bell(b.bed, t, midiHz(root - 2), 0.06, CHURCH_BELL, 5);
  },
};

// ---- 東欧・ロシア：正教の聖歌（イソン＝持続低音＋三度の重唱）、ズヴォン（鐘の連打）、のちにバラライカ ----

const east: Style = {
  id: "east",
  step: 0.45,
  steps: 8,
  reverb: 1.2,
  trim: 1.5,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const y = era.year;
    setKey(m, [0, 2, 3, 5, 7, 8, 10], 45);
    const { scale, root } = m;
    const bar = beat * 8;
    if (b.n % 4 === 0) m.prog = pick(rnd, [[0, 3, 4, 0], [0, 5, 3, 4], [0, 6, 3, 4], [0, 2, 3, 4]]);
    m.chord = y < 1700 ? 0 : (m.prog as number[])[b.n % 4];
    // イソン（低い持続の声）
    if (b.n % 2 === 0) voice(b.bed, t, midiHz(root), 0.07, bar * 2 - 0.3, "o");
    // 聖歌の旋律と、三度下の声
    for (let s = 0; s < 8; s += 2) {
      if (rnd() > 0.5 + era.density * 0.4) continue;
      const d = m.mel.next(rnd, scale.length, 0.3);
      if (d === null) continue;
      const len = beat * (rnd() < 0.3 ? 3.7 : 1.8);
      voice(b.inst, t + s * beat, hz(scale, root + 12, d), 0.075, len, "a");
      if (y >= 1100) voice(b.inst, t + s * beat, hz(scale, root + 12, d - 2), 0.045, len, "o");
    }
    // ズヴォン：大鐘と小鐘の連打
    const small: [number, number, number][] = [
      [1, 1, 1],
      [2.0, 0.45, 0.6],
      [3.01, 0.25, 0.4],
      [4.2, 0.15, 0.3],
    ];
    if (b.n % 8 === 0) bell(b.bed, t, midiHz(root - 3), 0.09, CHURCH_BELL, 6);
    if (y >= 1000 && b.n % 8 === 6) {
      for (let s = 0; s < 8; s++) {
        if (rnd() < 0.35) continue;
        bell(b.inst, t + s * beat * 0.5 + rnd() * 0.02, hz(scale, root + 36, pick(rnd, [0, 2, 4, 5])), 0.03, small, 1.6);
      }
    }
    if (y >= 1700) {
      // バラライカのトレモロ（和音の音を細かく刻む）
      const c = m.chord;
      if (b.n % 2 === 1 || rnd() < era.density * 0.5) {
        for (let s = 0; s < 8; s += 2) {
          const f = hz(scale, root + 12, c + pick(rnd, [0, 2, 4]));
          for (let r = 0; r < 4; r++) pluck(b.inst, t + s * beat + (r * beat) / 2, f, 0.035 * (r ? 0.75 : 1), { decay: 0.35, bright: 0.8, wave: "triangle", detune: 4 });
        }
      }
    }
  },
};

// ---- イスラーム世界：マカーム（バヤーティーは中立の 2 度＝微分音）、ウード、ネイ、ダフ／ダラブッカ ----

const MAQAMAT = [
  [0, 1.5, 3, 5, 7, 8, 10], // バヤーティー
  [0, 1, 4, 5, 7, 8, 10], // ヒジャーズ
  [0, 2, 3.5, 5, 7, 9, 10.5], // ラースト
  [0, 1.5, 3, 4, 7, 8, 10], // サバー（近似）
];

const islam: Style = {
  id: "islam",
  step: 0.3,
  steps: 8,
  reverb: 0.85,
  trim: 0.82,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const sec = Math.floor(b.n / 16);
    if (m.sec !== sec) {
      m.sec = sec;
      m.maqam = pick(rnd, MAQAMAT);
    }
    setKey(m, m.maqam as number[], 50);
    const { scale, root } = m;
    m.chord = 0;
    const taqsim = b.n % 16 < 4; // 句の初めはタクスィーム（拍のない独奏）
    if (b.n % 4 === 0) pad(b.bed, t, [midiHz(root - 12), midiHz(root - 5)], 0.035, beat * 32, { wave: "triangle", cut: 500 });
    if (taqsim) {
      // ネイ：長い音、前の音からなめらかに
      let s = 0;
      while (s < 8) {
        const d = m.mel.next(rnd, scale.length, 0.2);
        const len = 2 + Math.floor(rnd() * 3);
        if (d !== null) {
          const prev = m.last as number | undefined;
          const f = hz(scale, root + 12, d);
          flute(b.inst, t + s * beat, f, 0.08, beat * len, { breath: 0.55, vib: 0.009, from: prev && rnd() < 0.5 ? prev : undefined, glide: 0.25, cut: 2.6 });
          m.last = f;
        }
        s += len;
      }
      return;
    }
    // マクスーム：ドゥム・テク・・テク・ドゥム・・テク・
    const D = [0, 4];
    const T = [1, 3, 6];
    for (let s = 0; s < 8; s++) {
      const st = t + s * beat;
      if (D.includes(s)) drum(b.hit, st, 0.32, { f0: 120, f1: 72, decay: 0.45, noise: 0.25, ncut: 900 });
      else if (T.includes(s)) click(b.hit, st, 0.05, [3100, 4700], 0.05);
      else if (rnd() < era.density * 0.35) click(b.hit, st + beat * 0.5, 0.02, [3300, 5100], 0.035);
    }
    // ウード：旋律（時に装飾の二連）
    for (let s = 0; s < 8; s++) {
      if (rnd() > era.density * (s % 2 ? 0.4 : 0.85)) continue;
      const d = m.mel.next(rnd, scale.length, 0.2);
      if (d === null) continue;
      const f = hz(scale, root, d + 7);
      pluck(b.inst, t + s * beat, f, 0.075, { decay: 1.1, bright: 0.7, detune: 6, body: 3 });
      if (rnd() < 0.15) pluck(b.inst, t + (s + 0.5) * beat, hz(scale, root, d + 8), 0.05, { decay: 0.6, bright: 0.6, detune: 6 });
    }
  },
};

// ---- 南アジア：タンブーラの持続音、バーンスリー（ミーンド）、タブラのティーンタール ----

const RAGAS = [
  [0, 2, 4, 6, 7, 9, 11], // ヤマン
  [0, 1, 4, 5, 7, 8, 11], // バイラヴ
  [0, 2, 3, 5, 7, 9, 10], // カーフィー
  [0, 2, 4, 7, 9], // ブーパーリー
];
const THEKA = [
  ["Dha", "Dhin", "Dhin", "Dha"],
  ["Dha", "Dhin", "Dhin", "Dha"],
  ["Dha", "Tin", "Tin", "Ta"],
  ["Ta", "Dhin", "Dhin", "Dha"],
];

const south: Style = {
  id: "south",
  step: 0.55,
  steps: 4,
  reverb: 0.8,
  trim: 0.76,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const sec = Math.floor(b.n / 24);
    if (m.sec !== sec) {
      m.sec = sec;
      m.raga = pick(rnd, RAGAS);
    }
    setKey(m, m.raga as number[], 49);
    const { scale, root } = m;
    m.chord = 0;
    // タンブーラ：パ・サ・サ・低いサ
    const tan = [root - 5, root + 12 - 12, root, root - 12];
    tan.forEach((p, i) => pluck(b.bed, t + i * beat, midiHz(p), 0.045, { decay: 3.2, bright: 0.45, detune: 3, body: 1 }));
    const alap = b.n % 24 < 8;
    // バーンスリー
    let s = 0;
    while (s < 4) {
      const len = alap ? 2 + Math.floor(rnd() * 3) : rnd() < 0.6 ? 1 : 2;
      const d = m.mel.next(rnd, scale.length, alap ? 0.35 : 0.2);
      if (d !== null && rnd() < (alap ? 0.9 : 0.4 + era.density * 0.5)) {
        const f = hz(scale, root + 12, d);
        const prev = m.last as number | undefined;
        flute(b.inst, t + s * beat, f, 0.08, beat * len * 0.95, { breath: 0.4, vib: 0.007, from: prev && rnd() < 0.45 ? prev : undefined, glide: 0.22, wave: "sine", cut: 4 });
        m.last = f;
      }
      s += len;
    }
    if (alap) return;
    // タブラ
    const bols = THEKA[b.n % 4];
    const dayan = midiHz(root + 12);
    bols.forEach((bol, i) => {
      const st = t + i * beat;
      const sam = b.n % 4 === 0 && i === 0;
      if (bol === "Dha" || bol === "Dhin") drum(b.hit, st, sam ? 0.3 : 0.22, { f0: 105, f1: 78, decay: 0.55, bendUp: bol === "Dha" ? 1.2 : 1, noise: 0.1, ncut: 600 });
      const ring = bol === "Dhin" || bol === "Tin" ? 0.7 : 0.3;
      bell(b.hit, st, dayan, sam ? 0.11 : 0.08, [[1, 1, 1], [2, 0.45, 0.5], [3, 0.22, 0.3]], ring);
      if (rnd() < era.density * 0.4) click(b.hit, st + beat * 0.5, 0.025, [2300, 3400], 0.04);
    });
  },
};

// ---- 東アジア：五音音階（日本では陰旋法）、筝・琴、笛子・尺八、寺の鐘 ----

const BOWL: [number, number, number][] = [
  [1, 1, 1],
  [2.76, 0.4, 0.6],
  [5.4, 0.18, 0.35],
];

const eastasia: Style = {
  id: "eastasia",
  step: 0.5,
  steps: 8,
  reverb: 1,
  trim: 1.6,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const japan = b.variant === "japan";
    setKey(m, japan ? [0, 1, 5, 7, 8] : [0, 2, 4, 7, 9], japan ? 52 : 50);
    const { scale, root } = m;
    m.chord = 0;
    // 筝・琴：まばらな旋律、句の初めに時々かき上げ（グリッサンド）
    if (b.n % 8 === 0 && rnd() < 0.6) {
      const start = m.mel.deg - 4;
      for (let k = 0; k < 5; k++) pluck(b.inst, t + k * 0.07, hz(scale, root, start + k), 0.04 + k * 0.006, { decay: 1.8, bright: 0.55, detune: 3 });
    }
    for (let s = 0; s < 8; s++) {
      if (rnd() > era.density * (s % 2 ? 0.25 : 0.7)) continue;
      const d = m.mel.next(rnd, scale.length, 0.35);
      if (d === null) continue;
      pluck(b.inst, t + s * beat, hz(scale, root + 12, d), 0.075, { decay: 2.2, bright: 0.5, detune: 3, bend: rnd() < 0.18 ? -1 : 0 });
      if (rnd() < 0.2) pluck(b.inst, t + s * beat + 0.02, hz(scale, root, d), 0.035, { decay: 1.6, bright: 0.4, detune: 2 });
    }
    // 笛（尺八・笛子）の長い音
    if (b.n % 4 === 2 && rnd() < 0.75) {
      const d = pick(rnd, [0, 1, 2, 3, 4]);
      flute(b.inst, t + beat * 2, hz(scale, root + 12, d + scale.length), 0.065, beat * (4 + rnd() * 2), { breath: japan ? 0.75 : 0.45, vib: 0.008, cut: japan ? 2.2 : 3.5 });
    }
    // 寺の鐘・木魚
    if (b.n % 8 === 4) bell(b.bed, t, midiHz(root - 5), 0.075, BOWL, 7);
    if (b.n % 16 >= 12) for (let s = 0; s < 8; s += 2) click(b.hit, t + s * beat, 0.05, [880, 1320], 0.08);
  },
};

// ---- 東南アジア：スレンドロ（ほぼ 5 等分の音階）、ガムランの鍵盤（バルンガンと細かい装飾）、ゴング ----

const SLENDRO = [0, 2.4, 4.8, 7.2, 9.6];
const sea: Style = {
  id: "sea",
  step: 0.42,
  steps: 8,
  reverb: 0.95,
  trim: 1.16,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    setKey(m, SLENDRO, 50);
    const { scale, root } = m;
    m.chord = 0;
    // バルンガン（核の旋律）：2 小節ぶんを作り、4 拍ごとの終わり（スレ）を安定音に
    if (b.n % 2 === 0) {
      const core: number[] = [];
      for (let k = 0; k < 8; k++) {
        const d = m.mel.next(rnd, 5, 0);
        core.push(k === 3 || k === 7 ? pick(rnd, [0, 2, 3, 5]) : (d ?? 0));
      }
      m.core = core;
    }
    const core = m.core as number[];
    const half = (b.n % 2) * 4;
    const ombak = (f: number): [number, number, number][] => [
      [1, 1, 1],
      [1 + 4 / f, 0.7, 1],
      [2.71, 0.25, 0.5],
    ];
    for (let k = 0; k < 4; k++) {
      const st = t + k * 2 * beat;
      const d = core[half + k];
      const f = hz(scale, root + 12, d);
      bell(b.inst, st, f, 0.06, ombak(f), 1.3);
      // ボナン：次の音を先取りする細かい装飾（高い音域）
      const nxt = core[(half + k + 1) % 8];
      for (let r = 0; r < 4; r++) {
        if (rnd() > era.density * 0.95) continue;
        const dd = r % 2 ? nxt : nxt + (r < 2 ? 1 : -1);
        const ff = hz(scale, root + 24, dd);
        bell(b.inst, st + (r * beat) / 2, ff, 0.022, [[1, 1, 1], [1 + 3 / ff, 0.6, 1], [3.1, 0.15, 0.3]], 0.6);
      }
    }
    // クノン（最後）とクンプル（中ほど）
    const low = hz(scale, root, core[half + 3]);
    bell(b.bed, t + 7 * beat, low, 0.06, [[1, 1, 1], [1 + 2 / low, 0.8, 1], [2.4, 0.2, 0.4]], 2.6);
    bell(b.bed, t + 3 * beat, hz(scale, root - 12, core[half + 1]), 0.04, [[1, 1, 1], [1 + 2 / low, 0.8, 1]], 2.2);
    // ゴング・アグン（2 小節ごと）
    if (b.n % 2 === 0) bell(b.bed, t, 62, 0.16, [[1, 1, 1], [1.045, 0.8, 1], [2.01, 0.3, 0.6], [2.9, 0.1, 0.4]], 6.5, 0.02);
    // クンダン（太鼓）
    for (const s of [1, 5, 6]) if (rnd() < 0.6) drum(b.hit, t + s * beat, 0.14, { f0: 190, f1: 125, decay: 0.25, noise: 0.15, ncut: 1200 });
  },
};

// ---- サハラ以南アフリカ：12/8 の鈴の型、バラフォンのオスティナート、コラの分散音、トーキングドラム ----

const BELL12 = [0, 2, 4, 5, 7, 9, 11];
const BALAFON: [number, number, number][] = [
  [1, 1, 1],
  [3.9, 0.3, 0.25],
  [9.7, 0.07, 0.1],
];

const africa: Style = {
  id: "africa",
  step: 0.19,
  steps: 12,
  reverb: 0.6,
  trim: 1.1,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const sec = Math.floor(b.n / 16);
    if (m.sec !== sec) {
      m.sec = sec;
      m.hept = rnd() < 0.4;
    }
    setKey(m, m.hept ? [0, 2, 4, 5, 7, 9, 10] : [0, 2, 4, 7, 9], 55);
    const { scale, root } = m;
    m.chord = 0;
    // オスティナート（8 小節ごとに少し変える）
    if (!m.ost || b.n % 8 === 0) {
      const old = m.ost as (number | null)[] | undefined;
      const ost: (number | null)[] = [];
      for (let s = 0; s < 12; s++) {
        if (old && rnd() < 0.7) ost.push(old[s]);
        else ost.push(rnd() < 0.62 ? (m.mel.next(rnd, scale.length, 0) ?? 0) : null);
      }
      m.ost = ost;
    }
    const ost = m.ost as (number | null)[];
    for (let s = 0; s < 12; s++) {
      const st = t + s * beat;
      // 鈴（ガンコギ）の型
      if (BELL12.includes(s)) bell(b.hit, st, 1250, s === 0 ? 0.05 : 0.035, [[1, 1, 1], [2.4, 0.5, 0.6]], 0.14);
      shaker(b.hit, st, s % 3 === 0 ? 0.03 : 0.014, 0.08);
      const d = ost[s];
      if (d !== null && rnd() < 0.5 + era.density * 0.5) {
        const f = hz(scale, root, d);
        bell(b.inst, st, f, 0.07, BALAFON, 0.55);
        click(b.inst, st, 0.015, [f * 7.1], 0.02);
      }
      // 2 拍子の層（3 対 2）
      if (s % 3 === 0 && b.n % 4 >= 2) bell(b.inst, st, hz(scale, root - 12, pick(rnd, [0, 2, 4])), 0.04, BALAFON, 0.7);
    }
    // 低い太鼓
    drum(b.hit, t, 0.24, { f0: 115, f1: 68, decay: 0.45, noise: 0.15, ncut: 500 });
    drum(b.hit, t + 7 * beat, 0.16, { f0: 115, f1: 68, decay: 0.4 });
    // コラ（分散音）
    if (b.n % 8 >= 4) {
      for (let s = 0; s < 12; s += 2) {
        if (rnd() > era.density * 0.8) continue;
        pluck(b.inst, t + s * beat, hz(scale, root + 12, pick(rnd, [0, 2, 4, scale.length])), 0.04, { decay: 1.2, bright: 0.9, wave: "triangle", detune: 2 });
      }
    }
    // トーキングドラム（音程の上下する言葉のような句）
    if (b.n % 4 === 3) {
      const k = 3 + Math.floor(rnd() * 3);
      for (let i = 0; i < k; i++) {
        drum(b.hit, t + (6 + i * 1.5) * beat * 0.66 + 4 * beat, 0.13, { f0: 230 + rnd() * 50, f1: 150, decay: 0.32, bendUp: pick(rnd, [1, 1.3, 1.5]) });
      }
    }
  },
};

// ---- 南北アメリカ：先コロンブス期はケーナ・パンパイプ・ボンボ、のちにギター（セスキアルテラ）と旋律 ----

const americas: Style = {
  id: "americas",
  step: 0.3,
  steps: 6,
  reverb: 0.8,
  trim: 0.99,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const y = era.year;
    const colonial = y >= 1530;
    const sec = Math.floor(b.n / 16);
    if (m.sec !== sec) {
      m.sec = sec;
      m.major = y >= 1800 && rnd() < 0.5;
    }
    if (!colonial) setKey(m, [0, 3, 5, 7, 10], 52);
    else setKey(m, m.major ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 11], 52);
    const { scale, root } = m;
    if (b.n % 4 === 0) m.prog = m.major ? pick(rnd, [[0, 3, 4, 0], [0, 4, 3, 4], [0, 5, 3, 4]]) : pick(rnd, [[0, 3, 4, 0], [0, 5, 4, 0], [0, 3, 6, 4]]);
    m.chord = colonial ? (m.prog as number[])[b.n % 4] : 0;
    const north = b.variant === "north" && y < 1700;
    // 太鼓（ボンボ・北米ではフレームドラムの鼓動）
    if (north) {
      drum(b.hit, t, 0.2, { f0: 95, f1: 60, decay: 0.5, noise: 0.08 });
      drum(b.hit, t + 3 * beat, 0.15, { f0: 95, f1: 60, decay: 0.5 });
    } else {
      drum(b.hit, t, 0.22, { f0: 92, f1: 55, decay: 0.55, noise: 0.15, ncut: 700 });
      if (rnd() < 0.7) drum(b.hit, t + 3 * beat, 0.14, { f0: 92, f1: 55, decay: 0.4 });
      for (let s = 0; s < 6; s++) if (rnd() < 0.6) shaker(b.hit, t + s * beat, 0.015, 0.06);
    }
    if (colonial) {
      // ギター：6/8 と 3/4 を交互に（セスキアルテラ）
      const c = m.chord;
      const acc = b.n % 2 === 0 ? [0, 3] : [0, 2, 4];
      for (const s of acc) {
        for (let k = 0; k < 4; k++) {
          const f = hz(scale, root - 12, c + [0, 2, 4, 7][k]);
          pluck(b.inst, t + s * beat + k * 0.016, f, 0.035, { decay: 0.9, bright: 0.65, detune: 3, wave: "triangle" });
        }
      }
    }
    // 旋律：ケーナ（とパンパイプの応答）、植民地期以後は旋律の笛
    for (let s = 0; s < 6; s += 1) {
      if (s % 2 && rnd() > 0.3) continue;
      if (rnd() > 0.45 + era.density * 0.45) continue;
      const d = m.mel.next(rnd, scale.length, 0.3);
      if (d === null) continue;
      const pan = !colonial && b.n % 8 >= 4;
      flute(b.inst, t + s * beat, hz(scale, root + 12, d), 0.07, beat * (rnd() < 0.3 ? 2.6 : 1.4), {
        breath: pan || north ? 0.7 : 0.45,
        vib: pan ? 0 : 0.01,
        wave: pan ? "sine" : "triangle",
        cut: 2.6,
      });
    }
  },
};

// ---- オセアニア：オーストラリアはディジュリドゥと拍子木、太平洋の島々は割れ目太鼓と重唱。近代はギター・ウクレレ ----

const oceania: Style = {
  id: "oceania",
  step: 0.36,
  steps: 8,
  reverb: 0.75,
  trim: 1.1,
  play(b) {
    const { era, rnd, mem: m, t, beat } = b;
    const y = era.year;
    const modern = y >= 1820;
    setKey(m, modern ? [0, 2, 4, 7, 9] : [0, 3, 5, 7, 10], 52);
    const { scale, root } = m;
    m.chord = 0;
    m.harm = undefined;
    const bar = beat * 8;
    const aus = b.variant === "australia";
    if (aus) {
      if (b.n % 2 === 0) drone(b.bed, t, midiHz(root - 16), 0.3, bar * 2);
      const fast = b.n % 4 === 3;
      for (let s = 0; s < 8; s += fast ? 0.5 : 1) {
        if (!fast && s % 2 && rnd() < 0.6) continue;
        click(b.hit, t + s * beat, fast ? 0.08 : 0.12, [2300, 3150], 0.04);
      }
    } else {
      // 割れ目太鼓（木の太鼓）
      for (let s = 0; s < 8; s++) {
        if (![0, 3, 6].includes(s) && rnd() > era.density * 0.45) continue;
        const f = s === 0 ? 210 : pick(rnd, [260, 310]);
        drum(b.hit, t + s * beat, 0.13, { f0: f * 1.1, f1: f, decay: 0.28, noise: 0.08, ncut: 1500 });
        bell(b.hit, t + s * beat, f, 0.03, [[1, 1, 1], [2.3, 0.3, 0.4]], 0.3);
      }
    }
    // 歌（ハミング、島々では四度の重唱）
    for (let s = 0; s < 8; s += 2) {
      if (rnd() > 0.35 + era.density * 0.35) continue;
      const d = m.mel.next(rnd, scale.length, 0.4);
      if (d === null) continue;
      const len = beat * (rnd() < 0.4 ? 3.6 : 1.8);
      voice(b.inst, t + s * beat, hz(scale, root, d), 0.07, len, aus ? "m" : "a");
      if (!aus) voice(b.inst, t + s * beat, hz(scale, root, d - 2), 0.04, len, "o");
    }
    if (modern) {
      // ギター・ウクレレのかき鳴らし（I–IV–V）
      if (b.n % 4 === 0) m.prog = pick(rnd, [[0, 3, 4, 0], [0, 0, 3, 4], [0, 3, 0, 4]]);
      const major = [0, 2, 4, 5, 7, 9, 11];
      const c = (m.prog as number[])[b.n % 4];
      m.harm = major;
      m.chord = c;
      for (const s of [0, 3, 6]) {
        if (rnd() > era.density) continue;
        for (let k = 0; k < 4; k++) pluck(b.inst, t + s * beat + k * 0.014, hz(major, root, c + [0, 2, 4, 7][k]), 0.03, { decay: 0.7, bright: 0.9, wave: "triangle", detune: 3 });
      }
    }
  },
};

export const STYLES: Record<RegionId, Style> = { west, east, islam, south, eastasia, sea, africa, americas, oceania };
