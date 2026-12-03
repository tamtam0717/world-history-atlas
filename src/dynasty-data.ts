// 「王朝と君主の年表」のデータ：決まった舞台（現代の国の範囲）ごとに、各年にその舞台を最も広く持つ政体（王朝）の移り変わりと、
// その政体の君主（rulers）を求める。計算は年表を初めて開いたときに一度だけ（全舞台で数十 ms）。
//
// - 面積は舞台のピースの面積。owner の土地に加えて、外枠（frame）を描く政体はその年に overlord として囲む土地も数える
//   （神聖ローマ帝国・中世のフランス王国・東フランクなど。領邦が分かれていても帝国・王国が1本の帯になる）。
// - 主な帯（lane 0）：その年に最も広く持つ政体。入れ替わりが細かくならないよう、今の政体より 15% 以上広くなったら交代する。
// - 2本目の帯（lane 1）：舞台の 22% 以上を持つ 2 番目の政体（南北朝・東西ドイツ・宋と金など）。
// - 3 年未満の短い区間は前後に吸収する（地図の細かな揺れを年表に出さない）。
// - 本国でない土地（植民地など）は、植民地データの名前（なければ副ラベル）で呼び、帯に斜線を入れる。

import type { AtlasIndex, Ruler } from "./data";

export interface StageDef {
  key: string;
  /** 行の名前 */
  label: string;
  /** スマホなど狭いときの名前 */
  short: string;
  /** まとまり（行の見出し） */
  group: string;
  iso: string[];
  /** ピースの中心で絞る [西, 南, 東, 北]（中国本土・ヨーロッパ＝ロシアなど） */
  bbox?: [number, number, number, number];
}

export const DYNASTY_GROUPS = ["ヨーロッパ", "西アジア・北アフリカ", "南・東アジア", "アメリカ"] as const;

export const DYNASTY_STAGES: StageDef[] = [
  { key: "gbr", label: "イギリス", short: "英国", group: "ヨーロッパ", iso: ["GBR"] },
  { key: "fra", label: "フランス", short: "フランス", group: "ヨーロッパ", iso: ["FRA"] },
  { key: "esp", label: "スペイン", short: "スペイン", group: "ヨーロッパ", iso: ["ESP"] },
  { key: "ita", label: "イタリア", short: "イタリア", group: "ヨーロッパ", iso: ["ITA", "VAT", "SMR"] },
  { key: "deu", label: "ドイツ", short: "ドイツ", group: "ヨーロッパ", iso: ["DEU"] },
  { key: "pol", label: "ポーランド", short: "ポーランド", group: "ヨーロッパ", iso: ["POL"] },
  { key: "rus", label: "ロシア", short: "ロシア", group: "ヨーロッパ", iso: ["RUS"], bbox: [20, 40, 60, 70] },
  { key: "tur", label: "トルコ", short: "トルコ", group: "西アジア・北アフリカ", iso: ["TUR"] },
  { key: "egy", label: "エジプト", short: "エジプト", group: "西アジア・北アフリカ", iso: ["EGY"] },
  { key: "irq", label: "イラク", short: "イラク", group: "西アジア・北アフリカ", iso: ["IRQ"] },
  { key: "irn", label: "イラン", short: "イラン", group: "西アジア・北アフリカ", iso: ["IRN"] },
  { key: "ind", label: "インド", short: "インド", group: "南・東アジア", iso: ["IND"] },
  { key: "vnm", label: "ベトナム", short: "ベトナム", group: "南・東アジア", iso: ["VNM"] },
  { key: "chn", label: "中国", short: "中国", group: "南・東アジア", iso: ["CHN"], bbox: [100.5, 18, 135, 41.8] },
  { key: "mng", label: "モンゴル", short: "モンゴル", group: "南・東アジア", iso: ["MNG"] },
  { key: "kor", label: "朝鮮", short: "朝鮮", group: "南・東アジア", iso: ["KOR", "PRK"] },
  { key: "jpn", label: "日本", short: "日本", group: "南・東アジア", iso: ["JPN"], bbox: [128, 30, 146, 41.6] },
  { key: "usa", label: "アメリカ", short: "米国", group: "アメリカ", iso: ["USA"], bbox: [-125, 24, -66, 50] },
  { key: "mex", label: "メキシコ", short: "メキシコ", group: "アメリカ", iso: ["MEX"] },
  { key: "per", label: "ペルー", short: "ペルー", group: "アメリカ", iso: ["PER"] },
];

export interface RulerSeg {
  name: string;
  title?: string;
  /** 在位の年（データのまま。to がなければ現在まで） */
  from: number;
  to?: number;
  /** 描く区間 [x0, x1)（年） */
  x0: number;
  x1: number;
  /** 0：君主、1：首相・将軍など（両方がある政体だけ） */
  track: 0 | 1;
}

export interface DynRun {
  /** 政体の番号（atlas.polities） */
  pi: number;
  id: string;
  /** 区間 [from, to)（年） */
  from: number;
  to: number;
  /** 区間の中央の年の名前（正式な名前） */
  name: string;
  /** 短い名前（地図ラベルと同じ） */
  short: string;
  /** 前の区間と同じ政体（国名だけが変わった）か */
  cont: boolean;
  /** 国名だけが変わる区間の、括弧の中の名前（「日本（鎌倉幕府）」→「鎌倉幕府」）。幅が足りないときに使う */
  alt?: string;
  color: string;
  /** 本国でない土地（植民地・占領地など） */
  foreign: boolean;
  rulers: RulerSeg[];
  /** 君主の列が 2 本あるか */
  tracks: 1 | 2;
}

export interface DynRow {
  def: StageDef;
  lanes: [DynRun[], DynRun[]];
  /** 2本目の帯がある区間（年） [from, to)[] */
  split: [number, number][];
}

/** 首相・将軍など、君主と並ぶ実権者の称号 */
const SECOND_TITLE = /首相|宰相|総理|将軍|執権|関白|摂政|大臣|首班/;

export interface DynasticInput {
  idx: AtlasIndex;
  /** ピースの現代の国コード */
  iso: (piece: number) => string;
  areas: Float64Array;
  /** ピースの中心 [経度, 緯度]（bbox のある舞台だけで使う） */
  center: (piece: number) => [number, number];
  range: [number, number];
  /** 植民地データの名前（ピースのその年の状態から。なければ null） */
  colonyName?: (piece: number, year: number) => string | null;
}

export function buildDynasticRows(inp: DynasticInput, defs: StageDef[] = DYNASTY_STAGES): DynRow[] {
  return defs.map((def) => buildRow(def, inp));
}

function buildRow(def: StageDef, inp: DynasticInput): DynRow {
  const { idx, areas } = inp;
  const atlas = idx.atlas;
  const [y0, y1] = inp.range;
  const n = y1 - y0 + 1;
  const isos = new Set(def.iso);
  const pieces: number[] = [];
  for (let i = 0; i < atlas.pieceTimelines.length; i++) {
    if (!isos.has(inp.iso(i))) continue;
    if (def.bbox) {
      const [lon, lat] = inp.center(i);
      const [w, s, e, nn] = def.bbox;
      if (lon < w || lon > e || lat < s || lat > nn) continue;
    }
    pieces.push(i);
  }
  let total = 0;
  for (const i of pieces) total += areas[i] ?? 0;

  // 外枠を描く政体（frame）の、その年に外枠か
  const frameAt = (pi: number, y: number) => {
    const f = atlas.polities[pi]?.frame;
    if (!f) return false;
    if (f === true) return true;
    return (f.from ?? -Infinity) <= y && y <= (f.to ?? Infinity);
  };

  // 1. 政体ごとの、年ごとの面積（差分を足してから累積）
  const diff = new Map<number, Float64Array>();
  const add = (pi: number, from: number, to: number, a: number) => {
    let d = diff.get(pi);
    if (!d) diff.set(pi, (d = new Float64Array(n + 1)));
    d[from - y0] += a;
    d[to - y0] -= a;
  };
  for (const i of pieces) {
    const tl = atlas.pieceTimelines[i];
    const a = areas[i] ?? 0;
    if (!tl?.length || !a) continue;
    for (let k = 0; k < tl.length; k++) {
      const s = tl[k];
      const from = Math.max(y0, s[0]);
      const to = Math.min(y1 + 1, k + 1 < tl.length ? tl[k + 1][0] : y1 + 1);
      if (from >= to) continue;
      if (s[1] >= 0) add(s[1], from, to, a);
      const ov = s[2];
      if (ov >= 0 && ov !== s[1] && atlas.polities[ov]?.frame) {
        // 外枠の年だけ数える
        let y = from;
        while (y < to) {
          const on = frameAt(ov, y);
          let z = y + 1;
          while (z < to && frameAt(ov, z) === on) z++;
          if (on) add(ov, y, z, a);
          y = z;
        }
      }
    }
  }
  const area = new Map<number, Float64Array>();
  for (const [pi, d] of diff) {
    const out = new Float64Array(n);
    let v = 0;
    for (let k = 0; k < n; k++) out[k] = v += d[k];
    area.set(pi, out);
  }

  // 2. 年ごとの 1 番目・2 番目（入れ替わりにはゆとりを持たせる）
  const first = new Int32Array(n).fill(-1);
  const second = new Int32Array(n).fill(-1);
  const MIN1 = total * 0.08;
  const MIN2 = total * 0.22;
  let cur = -1;
  let cur2 = -1;
  for (let k = 0; k < n; k++) {
    let best = -1;
    let bv = 0;
    for (const [pi, a] of area) if (a[k] > bv) [best, bv] = [pi, a[k]];
    if (bv < MIN1) best = -1;
    if (cur >= 0 && best !== cur) {
      const cv = area.get(cur)![k];
      if (cv >= MIN1 && cv * 1.15 >= bv) best = cur;
    }
    cur = best;
    first[k] = best;
    let b2 = -1;
    let v2 = 0;
    for (const [pi, a] of area) if (pi !== best && a[k] > v2) [b2, v2] = [pi, a[k]];
    if (cur2 >= 0 && cur2 !== best && b2 !== cur2) {
      const cv = area.get(cur2)![k];
      if (cv >= MIN2 * 0.8 && cv * 1.15 >= v2) [b2, v2] = [cur2, cv];
    }
    if (v2 < MIN2) b2 = -1;
    cur2 = b2;
    second[k] = b2;
  }

  // 3. 区間にまとめ、短いものを吸収
  const lane0 = smooth(toRuns(first, y0), 3);
  const lane1 = smooth(toRuns(second, y0), 4).filter((r) => r.pi >= 0);
  // 外枠として数えた政体は、本国でなくても他国の支配とはしない（神聖ローマ帝国のドイツ・イタリアなど）
  const framed = new Set<number>();
  for (const pi of area.keys()) if (atlas.polities[pi]?.frame) framed.add(pi);
  const make = (r: Span) => splitByName(r, inp).map((s, j) => makeRun(s, j > 0, pieces, inp, framed.has(s.pi)));
  const runs0 = withAlt(lane0.filter((r) => r.pi >= 0).flatMap(make));
  const runs1 = withAlt(lane1.flatMap(make));
  return { def, lanes: [runs0, runs1], split: runs1.map((r) => [r.from, r.to] as [number, number]) };
}

type Span = { pi: number; from: number; to: number };

/** 同じ政体が国名だけ変えて続く区間では、括弧の中の名前を alt にする */
function withAlt(runs: DynRun[]): DynRun[] {
  for (let i = 0; i < runs.length; ) {
    let j = i + 1;
    while (j < runs.length && runs[j].cont && runs[j].pi === runs[i].pi) j++;
    if (j - i > 1) {
      for (let k = i; k < j; k++) {
        const m = /（([^（）]+)）$/.exec(runs[k].name);
        if (m) runs[k].alt = m[1];
      }
    }
    i = j;
  }
  return runs;
}

function toRuns(a: Int32Array, y0: number): Span[] {
  const out: Span[] = [];
  for (let k = 0; k < a.length; k++) {
    const last = out[out.length - 1];
    if (last && last.pi === a[k]) last.to = y0 + k + 1;
    else out.push({ pi: a[k], from: y0 + k, to: y0 + k + 1 });
  }
  return out;
}

/** 短い区間（min 年未満）を隣に吸収し、同じ政体の隣り合う区間をつなぐ */
function smooth(runs: Span[], min: number): Span[] {
  let rs = runs.slice();
  for (let pass = 0; pass < 3; pass++) {
    const out: Span[] = [];
    for (let j = 0; j < rs.length; j++) {
      const r = { ...rs[j] };
      const prev = out[out.length - 1];
      const next = rs[j + 1];
      if (r.to - r.from < min && (prev || next)) {
        // 前と後が同じ政体ならつなぐ。そうでなければ長い方へ
        if (prev && next && prev.pi === next.pi) {
          prev.to = r.to;
          continue;
        }
        if (prev && (!next || prev.to - prev.from >= next.to - next.from)) {
          prev.to = r.to;
          continue;
        }
        if (next) {
          rs[j + 1] = { ...next, from: r.from };
          continue;
        }
      }
      if (prev && prev.pi === r.pi) prev.to = r.to;
      else out.push(r);
    }
    rs = out;
  }
  return rs;
}

/** 同じ政体の区間を、国名（names）の変わる年で分ける（ザンド朝 → ガージャール朝、王国 → 共和国など） */
function splitByName(r: Span, inp: DynasticInput): Span[] {
  const p = inp.idx.atlas.polities[r.pi];
  if (!p?.names?.length) return [r];
  const out: Span[] = [];
  let prev = "";
  for (let y = r.from; y < r.to; y++) {
    const nm = inp.idx.polityName(p, y);
    if (out.length && nm === prev) out[out.length - 1].to = y + 1;
    else out.push({ pi: r.pi, from: y, to: y + 1 });
    prev = nm;
  }
  return out;
}

function makeRun(r: Span, cont: boolean, pieces: number[], inp: DynasticInput, framed: boolean): DynRun {
  const { idx } = inp;
  const p = idx.atlas.polities[r.pi];
  const mid = Math.floor((r.from + r.to - 1) / 2);
  const foreign = !framed && !isHome(inp, p.id, pieces, mid, r.from, r.to);
  let name = idx.polityName(p, mid);
  let short = idx.shortName(p, mid);
  if (foreign) {
    // 植民地データの名前、なければ副ラベル（政体のこの舞台の土地の半分以上にあたるもの）
    const cnt = new Map<string, number>();
    let all = 0;
    for (const i of pieces) {
      const s = idx.pieceState(i, mid);
      if (!s || s[1] !== r.pi) continue;
      all += inp.areas[i] ?? 0;
      let nm = inp.colonyName?.(i, mid) ?? null;
      if (!nm) {
        let lab = "";
        for (const e of idx.atlas.regions[s[4]]?.timeline ?? []) {
          if (e.from > mid) break;
          lab = e.label ?? "";
        }
        nm = lab.split("\n")[0] || null;
      }
      if (nm) cnt.set(nm, (cnt.get(nm) ?? 0) + (inp.areas[i] ?? 0));
    }
    let best = "";
    let v = 0;
    for (const [k, a] of cnt) if (a > v) [best, v] = [k, a];
    if (best && v >= all * 0.5) {
      name = best;
      short = best.replace(/（[^（）]*）$/, "") || best;
    }
  }
  const { rulers, tracks } = rulerSegs(p.rulers ?? [], r.from, r.to);
  return { pi: r.pi, id: p.id, from: r.from, to: r.to, name, short, cont, color: p.color ?? "#c8c0b0", foreign, rulers, tracks };
}

/**
 * 本国の土地か：本国（polityHomeIso、なければ polityStage）の国に舞台が入っているか、区間の間に首都が舞台にあったか
 * （カール大帝の宮廷アーヘンのように、首都が移った国も本国として扱う）。どれもデータがなければ本国とみなす
 */
function isHome(inp: DynasticInput, id: string, pieces: number[], year: number, from: number, to: number): boolean {
  const atlas = inp.idx.atlas;
  const isos = new Set(pieces.map((i) => inp.iso(i)));
  const groups = atlas.polityHomeIso?.[id];
  const st = atlas.polityStage?.[id];
  const caps = atlas.polityCapitalIso?.[id];
  if (groups?.some(([f, t, list]) => (f == null || f <= year) && (t == null || year <= t) && list.some((x) => isos.has(x)))) return true;
  if (!groups && st && isos.has(st)) return true;
  if (caps?.some(([f, t, iso]) => (f == null || f < to) && (t == null || t >= from) && isos.has(iso))) return true;
  return !groups && !st && !caps?.length;
}

/** 区間 [from, to) の中の君主を、描く区間にする。君主と首相・将軍の両方があれば 2 列 */
function rulerSegs(list: Ruler[], from: number, to: number): { rulers: RulerSeg[]; tracks: 1 | 2 } {
  const segs = list
    .map((r) => {
      const end = r.to == null ? to : Math.max(r.from + 1, r.to);
      return { r, x0: Math.max(from, r.from), x1: Math.min(to, end), second: SECOND_TITLE.test(r.title ?? "") };
    })
    .filter((s) => s.x1 > s.x0);
  const hasFirst = segs.some((s) => !s.second);
  const hasSecond = segs.some((s) => s.second);
  const two = hasFirst && hasSecond;
  const out: RulerSeg[] = [];
  for (const track of two ? [0, 1] : [0]) {
    const mine = segs.filter((s) => !two || (track === 1) === s.second).sort((a, b) => a.x0 - b.x0 || b.x1 - a.x1);
    let end = -Infinity;
    for (const s of mine) {
      // 共同統治などで重なる分は、前の君主の後から描く
      const x0 = Math.max(s.x0, end);
      if (s.x1 <= x0) continue;
      out.push({ name: s.r.name, title: s.r.title, from: s.r.from, to: s.r.to, x0, x1: s.x1, track: track as 0 | 1 });
      end = s.x1;
    }
  }
  return { rulers: out, tracks: two ? 2 : 1 };
}
