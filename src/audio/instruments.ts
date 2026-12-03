// 合成の楽器（Web Audio のノードだけで作る。音声ファイルは使わない）
//
// どの楽器も「1音 = 数個のノード」で、鳴り終わる時刻に stop() して後片づけはブラウザに任せる。
// iPhone の Safari でも軽いように、1音あたりのオシレーターは多くても 3〜4 個にしている。

export interface Out {
  ctx: BaseAudioContext;
  dest: AudioNode;
}

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
/** 1 秒の白色雑音（息・打楽器の擦れ・残響の素） */
export function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = b.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < d.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      d[i] = (s / 0x3fffffff - 1) * 0.9;
    }
    noiseCache.set(ctx, b);
  }
  return b;
}

/** 残響のインパルス応答（雑音を指数で減衰。左右で別の雑音、プリディレイつき、高域は早く減衰） */
export function makeImpulse(ctx: BaseAudioContext, seconds: number, preDelay: number, decayPow = 3.2): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * (seconds + preDelay));
  const b = ctx.createBuffer(2, len, sr);
  const pre = Math.floor(sr * preDelay);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let s = 987 + ch * 7919;
    let lp = 0;
    for (let i = pre; i < len; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const n = s / 2147483648 - 1;
      const x = (i - pre) / (len - pre);
      // 減衰とともに低域通過を強める（だんだん暗くなる残響）
      const k = 0.55 + 0.4 * x;
      lp = lp * k + n * (1 - k);
      d[i] = lp * Math.pow(1 - x, decayPow) * 1.6;
    }
    // 初期反射（数本）
    for (let r = 0; r < 9; r++) {
      const at = pre + Math.floor(sr * (0.004 + 0.009 * r + 0.003 * ch));
      if (at < len) d[at] += (r % 2 ? -1 : 1) * 0.35 * Math.pow(0.82, r);
    }
  }
  return b;
}

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
export { midiHz };

function env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.setTargetAtTime(0, t + attack, decay / 4.5);
}

/** 弦をはじく音（ウード・琴・ギター・コラ）。2 つの少しずれた鋸歯状波 → 閉じていく低域通過 */
export function pluck(
  o: Out,
  t: number,
  f: number,
  v: number,
  p: { decay?: number; bright?: number; detune?: number; bend?: number; wave?: OscillatorType; body?: number } = {},
) {
  const { ctx } = o;
  const decay = p.decay ?? 1.4;
  const bright = p.bright ?? 1;
  const g = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.Q.value = p.body ?? 2;
  const top = Math.min(14000, f * 10 * bright);
  lp.frequency.setValueAtTime(top, t);
  lp.frequency.exponentialRampToValueAtTime(Math.max(120, f * 1.3), t + decay * 0.45);
  env(g, t, v, 0.004, decay);
  lp.connect(g).connect(o.dest);
  const end = t + decay * 1.1 + 0.05;
  const det = p.detune ?? 7;
  for (const d of det ? [-det, det] : [0]) {
    const osc = ctx.createOscillator();
    osc.type = p.wave ?? "sawtooth";
    osc.detune.value = d;
    if (p.bend) {
      // 押し手（琴・ウードの装飾）：少し上から本来の音へ、または本来の音から上へ
      osc.frequency.setValueAtTime(f * Math.pow(2, p.bend / 12), t);
      osc.frequency.exponentialRampToValueAtTime(f, t + 0.12);
    } else osc.frequency.value = f;
    osc.connect(lp);
    osc.start(t);
    osc.stop(end);
  }
}

/** 余韻の長い打鍵（鐘・ガムランの鍵盤・椀）。partials は [倍率, 音量, 減衰の倍率] */
export function bell(o: Out, t: number, f: number, v: number, partials: [number, number, number][], decay: number, attack = 0.002) {
  const { ctx } = o;
  const end = t + decay * 1.2 + 0.05;
  for (const [r, a, dm] of partials) {
    const fr = f * r;
    if (fr > 16000) continue;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = fr;
    const g = ctx.createGain();
    env(g, t, v * a, attack, decay * dm);
    osc.connect(g).connect(o.dest);
    osc.start(t);
    osc.stop(end);
  }
}

/** 笛（ネイ・バーンスリー・笛子・尺八・ケーナ）。三角波 + 遅れてかかるビブラート + 息の雑音 */
export function flute(
  o: Out,
  t: number,
  f: number,
  v: number,
  dur: number,
  p: { vib?: number; breath?: number; from?: number; glide?: number; wave?: OscillatorType; cut?: number } = {},
) {
  const { ctx } = o;
  const g = ctx.createGain();
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = Math.min(12000, f * (p.cut ?? 3.2));
  const att = Math.min(0.14, dur * 0.3);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + att);
  g.gain.setValueAtTime(v * 0.92, t + Math.max(att, dur - 0.08));
  g.gain.linearRampToValueAtTime(0, t + dur + 0.18);
  const osc = ctx.createOscillator();
  osc.type = p.wave ?? "triangle";
  if (p.from) {
    // ミーンド（音から音へなめらかに移る）
    osc.frequency.setValueAtTime(p.from, t);
    osc.frequency.exponentialRampToValueAtTime(f, t + (p.glide ?? 0.18));
  } else osc.frequency.value = f;
  const end = t + dur + 0.25;
  const vib = p.vib ?? 0.006;
  if (vib > 0 && dur > 0.5) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 4.6 + (f % 7) * 0.08;
    const lg = ctx.createGain();
    lg.gain.setValueAtTime(0, t);
    lg.gain.linearRampToValueAtTime(0, t + dur * 0.35);
    lg.gain.linearRampToValueAtTime(f * vib, t + dur * 0.8);
    lfo.connect(lg).connect(osc.frequency);
    lfo.start(t);
    lfo.stop(end);
  }
  osc.connect(lp).connect(g).connect(o.dest);
  osc.start(t);
  osc.stop(end);
  const br = p.breath ?? 0.25;
  if (br > 0) {
    const n = ctx.createBufferSource();
    n.buffer = noiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = Math.min(9000, f * 2.2);
    bp.Q.value = 1.4;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0, t);
    ng.gain.linearRampToValueAtTime(v * br, t + 0.03);
    ng.gain.setTargetAtTime(v * br * 0.25, t + 0.05, 0.08);
    ng.gain.linearRampToValueAtTime(0, t + dur + 0.1);
    n.connect(bp).connect(ng).connect(o.dest);
    n.start(t, (f * 0.013) % 0.5);
    n.stop(Math.min(end, t + 0.95));
  }
}

const VOWELS: Record<string, [number, number]> = { a: [730, 1090], o: [470, 830], u: [330, 870], e: [530, 1840], m: [280, 1200] };

/** 歌声（聖歌・ズナメニ聖歌・ハミング）。鋸歯状波 → 2 つのフォルマント */
export function voice(o: Out, t: number, f: number, v: number, dur: number, vowel: keyof typeof VOWELS = "o", from?: number) {
  const { ctx } = o;
  const osc = ctx.createOscillator();
  osc.type = "sawtooth";
  if (from) {
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(f, t + 0.2);
  } else osc.frequency.value = f;
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5.1;
  const lg = ctx.createGain();
  lg.gain.setValueAtTime(0, t);
  lg.gain.linearRampToValueAtTime(f * 0.005, t + Math.max(0.4, dur * 0.6));
  lfo.connect(lg).connect(osc.frequency);
  const g = ctx.createGain();
  const att = Math.min(0.35, dur * 0.35);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + att);
  g.gain.setValueAtTime(v, t + Math.max(att, dur - 0.1));
  g.gain.linearRampToValueAtTime(0, t + dur + 0.35);
  const [f1, f2] = VOWELS[vowel];
  for (const [ff, q, a] of [
    [f1, 6, 1],
    [f2, 9, 0.45],
  ] as const) {
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = ff;
    bp.Q.value = q;
    const ag = ctx.createGain();
    ag.gain.value = a * 2.6;
    osc.connect(bp).connect(ag).connect(g);
  }
  g.connect(o.dest);
  const end = t + dur + 0.4;
  osc.start(t);
  osc.stop(end);
  lfo.start(t);
  lfo.stop(end);
}

/** 持続する和音・低音（オルガン・弦の合奏・タンブーラの下地）。ゆっくり立ち上がり、ゆっくり消える */
export function pad(o: Out, t: number, freqs: number[], v: number, dur: number, p: { wave?: OscillatorType; cut?: number; attack?: number; detune?: number } = {}) {
  const { ctx } = o;
  const g = ctx.createGain();
  const att = p.attack ?? Math.min(1.2, dur * 0.3);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + att);
  g.gain.setValueAtTime(v, t + Math.max(att, dur - att));
  g.gain.linearRampToValueAtTime(0, t + dur + att * 0.8);
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = p.cut ?? 1600;
  lp.Q.value = 0.5;
  lp.connect(g).connect(o.dest);
  const end = t + dur + att + 0.05;
  const det = p.detune ?? 5;
  freqs.forEach((f, i) => {
    const osc = ctx.createOscillator();
    osc.type = p.wave ?? "triangle";
    osc.frequency.value = f;
    osc.detune.value = i % 2 ? det : -det;
    osc.connect(lp);
    osc.start(t);
    osc.stop(end);
  });
}

/** 太鼓（フレームドラム・ダラブッカ・タブラの低音・戦の大太鼓）。音程が下がる正弦波 + 皮の擦れ */
export function drum(o: Out, t: number, v: number, p: { f0: number; f1: number; decay: number; noise?: number; ncut?: number; bendUp?: number }) {
  const { ctx } = o;
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(p.f0, t);
  osc.frequency.exponentialRampToValueAtTime(p.f1, t + p.decay * 0.5);
  if (p.bendUp) osc.frequency.exponentialRampToValueAtTime(p.f1 * p.bendUp, t + p.decay * 0.9);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + 0.003);
  g.gain.setTargetAtTime(0, t + 0.004, p.decay / 4);
  osc.connect(g).connect(o.dest);
  const end = t + p.decay * 1.3 + 0.05;
  osc.start(t);
  osc.stop(end);
  if (p.noise) {
    const n = ctx.createBufferSource();
    n.buffer = noiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = p.ncut ?? 1800;
    bp.Q.value = 0.9;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(v * p.noise, t);
    ng.gain.setTargetAtTime(0, t + 0.002, 0.025);
    n.connect(bp).connect(ng).connect(o.dest);
    n.start(t, (p.f0 * 0.0071) % 0.8);
    n.stop(t + 0.2);
  }
}

/** 木・金属の短い音（拍子木・ベル・シェイカー）。freqs の正弦波 か 高域の雑音 */
export function click(o: Out, t: number, v: number, freqs: number[], decay = 0.06) {
  const { ctx } = o;
  for (const f of freqs) {
    const osc = ctx.createOscillator();
    osc.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v / freqs.length, t + 0.001);
    g.gain.setTargetAtTime(0, t + 0.002, decay / 4);
    osc.connect(g).connect(o.dest);
    osc.start(t);
    osc.stop(t + decay * 1.4 + 0.02);
  }
}

export function shaker(o: Out, t: number, v: number, len = 0.07) {
  const { ctx } = o;
  const n = ctx.createBufferSource();
  n.buffer = noiseBuffer(ctx);
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 5200;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + len * 0.35);
  g.gain.linearRampToValueAtTime(0, t + len);
  n.connect(hp).connect(g).connect(o.dest);
  n.start(t, ((t * 7.3) % 0.8) + 0.05);
  n.stop(t + len + 0.02);
}

/** ディジュリドゥのような唸り（低い鋸歯状波 → ゆっくり揺れる帯域通過） */
export function drone(o: Out, t: number, f: number, v: number, dur: number) {
  const { ctx } = o;
  const osc = ctx.createOscillator();
  osc.type = "sawtooth";
  osc.frequency.value = f;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 4;
  bp.frequency.value = f * 6;
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0.9 + (f % 3) * 0.1;
  const lg = ctx.createGain();
  lg.gain.value = f * 3.2;
  lfo.connect(lg).connect(bp.frequency);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + 0.6);
  g.gain.setValueAtTime(v, t + dur - 0.6);
  g.gain.linearRampToValueAtTime(0, t + dur + 0.4);
  osc.connect(bp).connect(g).connect(o.dest);
  const end = t + dur + 0.45;
  osc.start(t);
  osc.stop(end);
  lfo.start(t);
  lfo.stop(end);
}
