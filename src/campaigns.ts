// 「戦役の再生」：戦争の遠征・作戦を、日付を進めながら地図の上で再生する（data/campaigns。docs/data-format.md の「戦役」）。
//
// 見せ方（文字を読まなくても伝わるように）
// - 軍は陣営の色の帯で、帯の幅＝その時の兵力（ミナールの図と同じ）。通った道に幅の移り変わりが残るので、軍がやせ細っていくのが見える。
// - 退却の道は暗い色＋白い破線。これからの道は淡い点線。
// - 軍の先頭は帯の太さに合わせた矢じり（止まっている軍は丸）。
// - 戦い・包囲に差しかかると、その場所が光って広がる（勝った側の色）。終わった戦いは、損害の大きさの丸として残る。
// - 寒さ（気温のデータがあるとき）は、地図の縁の青い霜の濃さで。
//
// 時間の進め方：戦役の日付（日数）を、段階ごとに「見る時間」に割り当てる（長い段階でも 16 秒ほど）。戦いの前後は
// ゆっくり（ガウス関数の重みで、なめらかに減速・加速する）。再生・一時停止の出入りと、‹ › での移動もこの「見る時間」の上で
// なめらかに動かすので、軍が飛ぶことはない。地図の年は日付の年についていく（国境も変わる）。
//
// 重さへの配慮：軍の道筋（public/data/campaigns.json）は戦役を選んだときに読む。毎フレームの仕事は再生・移動の間だけ（毎秒 30 コマまで、
// 画面が隠れたら止める）。通った道（帯）の地物は 150ms ごとにまとめて送り、その間は先頭の短い線だけを毎フレーム送る。

import type { Feature, FeatureCollection, LineString, Point } from "geojson";
import type { ExpressionSpecification, GeoJSONSource, Map as MLMap, Marker } from "maplibre-gl";
import * as maplibregl from "maplibre-gl";
import type { AtlasIndex, CampaignIndex } from "./data";
import type { AtlasMap } from "./map";
import { escY, type Panel } from "./panel";
import { isEn, onLang } from "./lang";
import "./campaigns.css";

interface Side {
  id: string;
  name: string;
  color: string;
  polities: string[];
  note?: string;
}
type Prec = "day" | "month" | "year";
interface Phase {
  t0: number;
  t1: number;
  title: string;
  text?: string;
  major?: boolean;
  prec: Prec;
}
interface Waypoint {
  t0: number;
  t1: number;
  place: string;
  at: [number, number];
  prec: Prec;
  s?: number;
  text?: string;
  retreat?: boolean;
}
interface Army {
  id: string;
  name: string;
  side: string;
  color: string;
  leader?: string;
  note?: string;
  minor?: boolean;
  end: "hold" | "fade" | "merge";
  /** 点（経度・緯度を交互に） */
  p: number[];
  /** 点ごとの時刻（日数） */
  t: number[];
  /** 点ごとの兵力 */
  s: number[];
  /** その点に着くまでの道が退却か */
  r: number[];
  wp: Waypoint[];
}
interface Battle {
  t0: number;
  t1: number;
  prec: Prec;
  name: string;
  /** 英語表記（英語表記モードの地図のラベル。主な戦いだけ） */
  en?: string;
  place: string;
  at: [number, number];
  kind: string;
  winner?: string;
  result?: string;
  text?: string;
  strength?: Record<string, number>;
  losses?: Record<string, number>;
  event?: string;
  ey?: number;
  major?: boolean;
}
interface Campaign {
  id: string;
  name: string;
  war?: string;
  t0: number;
  t1: number;
  summary: string;
  note?: string;
  calendar: string | null;
  scale: number;
  sides: Side[];
  phases: Phase[];
  armies: Army[];
  battles: Battle[];
  temps?: { t: number; c: number; place?: string }[];
  sources: string[];
}

export interface CampaignDeps {
  map: AtlasMap;
  idx: AtlasIndex;
  panel: Panel;
  base: string;
  range: [number, number];
  /** 年を移す（main.ts の setYear） */
  setYear(y: number): void;
  /** カードに隠れる部分 */
  avoid(): { left: number; bottom: number };
  /** 状態が変わった（URL・カードを書き直す） */
  changed(): void;
  /** バーの名前を押した：国の選択をやめて戦役のカードに戻す */
  showCard(): void;
  /** × で閉じた */
  exit(): void;
}

const DAY = 86400000;
const SRC = { trail: "cmp-trail", head: "cmp-head", future: "cmp-future", battles: "cmp-battles" } as const;
const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** 日数 → 年・月・日 */
function ymd(t: number): [number, number, number] {
  const d = new Date(Math.floor(t + 1e-6) * DAY);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}
/** 戦いの日付（何日も続いたものは「〜終わりの日」まで。包囲が落ちた日と誤解されないように） */
function battleDays(b: { t0: number; t1: number; prec: Prec }): string {
  const a = formatDay(b.t0, b.prec);
  if (!(b.t1 - b.t0 > 1)) return a;
  const e = formatDay(b.t1, b.prec);
  if (e === a) return a;
  return `${a}〜${ymd(b.t0)[0] === ymd(b.t1)[0] ? e.replace(/^\d+年/, "") : e}`;
}
export function formatDay(t: number, prec: Prec = "day"): string {
  const [y, m, d] = ymd(t);
  if (prec === "year") return `${y}年`;
  if (prec === "month") return `${y}年${m}月`;
  return `${y}年${m}月${d}日`;
}
const yearOfDay = (t: number) => ymd(t)[0];

/** 人数を短く（12.7万・8,000） */
function people(n: number): string {
  if (n >= 10000) {
    const v = n / 10000;
    return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10}万`;
  }
  return n.toLocaleString("ja-JP");
}

/** 色を黒と混ぜる（退却の色） */
function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => Math.round(x * (1 - k) + 18 * k));
  return `#${c.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** 帯の幅（拡大率 5 のときの px）。兵力に比例（ミナールの図と同じ）。細すぎる軍も見えるように 1.2px を足す */
const widthOf = (s: number, scale: number) => 1.2 + 20 * (s / scale);
/** 地図の拡大率による倍率（レイヤーの式と同じ） */
function zoomFactor(z: number): number {
  const stops: [number, number][] = [
    [2, 0.4],
    [5, 1],
    [8, 1.7],
  ];
  if (z <= stops[0][0]) return stops[0][1];
  if (z >= stops[2][0]) return stops[2][1];
  const [a, b] = z < 5 ? [stops[0], stops[1]] : [stops[1], stops[2]];
  const base = 1.6;
  const f = (Math.pow(base, z - a[0]) - 1) / (Math.pow(base, b[0] - a[0]) - 1);
  return a[1] + (b[1] - a[1]) * f;
}
/** 帯の幅の式（add px を足す）。zoom は interpolate の一番外に置く決まりなので、足し算は段ごとに入れる */
function widthExpr(add = 0): ExpressionSpecification {
  const k = (f: number): ExpressionSpecification => (add ? ["+", add, ["*", ["get", "w"], f]] : ["*", ["get", "w"], f]);
  return ["interpolate", ["exponential", 1.6], ["zoom"], 2, k(0.4), 5, k(1), 8, k(1.7)];
}
/**
 * 帯のずらし（line-offset）：陣営ごとに進む向きの右（o=1）か左（o=-1）へ、帯の幅の半分だけずらす。
 * 同じ道を敵味方が進んでも、行きと帰り（退却）でも、帯が重ならずに並ぶ（ミナールの図と同じ）
 */
function offsetExpr(): ExpressionSpecification {
  const k = (f: number): ExpressionSpecification => ["*", ["get", "o"], ["+", 1, ["*", ["get", "w"], f * 0.5]]];
  return ["interpolate", ["exponential", 1.6], ["zoom"], 2, k(0.4), 5, k(1), 8, k(1.7)];
}

/** 軍のその時刻の位置・兵力・進む向き（点の番号 k と、k→k+1 の間の割合 f） */
interface ArmyAt {
  on: boolean;
  /** 1 → 0：合流・解散で消えていく */
  alpha: number;
  lon: number;
  lat: number;
  s: number;
  k: number;
  f: number;
  retreat: boolean;
  moving: boolean;
}

/** 「見る時間」の表（日数 → 秒）。段階の長さ・戦いの前後の減速から作る */
class Warp {
  readonly t0: number;
  readonly step: number;
  readonly r: Float64Array;
  constructor(c: Campaign) {
    this.t0 = c.t0;
    const span = Math.max(1, c.t1 - c.t0);
    const n = Math.min(40000, Math.max(400, Math.ceil(span / 0.08)));
    this.step = span / n;
    // 段階ごとの基本の速さ（日/秒）。段階の外（すき間）は 2 秒で通る
    const speedAt = (t: number) => {
      for (const p of c.phases) {
        if (t >= p.t0 && t < p.t1) {
          const d = Math.max(0.5, p.t1 - p.t0);
          const sec = clamp(3.5 + 2.4 * Math.sqrt(d), 4, p.major ? 17 : 13);
          return d / sec;
        }
      }
      return span / 2;
    };
    // 戦いの前後のゆっくりした時間（ガウス関数。積分が hold 秒）
    const bumps = c.battles.map((b) => {
      const mid = (b.t0 + b.t1) / 2;
      const v = speedAt(mid);
      const sigma = Math.max((b.t1 - b.t0) / 2 + 0.3, 0.45 * v);
      const hold = b.major ? 2.6 : b.kind === "event" || b.kind === "treaty" ? 1.1 : 1.5;
      return { mid, sigma, a: hold / (sigma * Math.sqrt(Math.PI)) };
    });
    const r = new Float64Array(n + 1);
    for (let i = 1; i <= n; i++) {
      const t = this.t0 + (i - 0.5) * this.step;
      let dens = 1 / speedAt(t);
      for (const b of bumps) {
        const z = (t - b.mid) / b.sigma;
        if (z * z < 30) dens += b.a * Math.exp(-z * z);
      }
      r[i] = r[i - 1] + dens * this.step;
    }
    this.r = r;
  }
  get total(): number {
    return this.r[this.r.length - 1];
  }
  /** 日数 → 秒 */
  toReal(t: number): number {
    const x = clamp((t - this.t0) / this.step, 0, this.r.length - 1);
    const i = Math.min(this.r.length - 2, Math.floor(x));
    return this.r[i] + (this.r[i + 1] - this.r[i]) * (x - i);
  }
  /** 秒 → 日数 */
  toDay(sec: number): number {
    const r = this.r;
    if (sec <= 0) return this.t0;
    if (sec >= r[r.length - 1]) return this.t0 + (r.length - 1) * this.step;
    let lo = 0;
    let hi = r.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (r[mid] <= sec) lo = mid;
      else hi = mid;
    }
    const f = (sec - r[lo]) / (r[hi] - r[lo] || 1);
    return this.t0 + (lo + f) * this.step;
  }
}

export class CampaignMode {
  private data: Map<string, Campaign> | null = null;
  private loading: Promise<Map<string, Campaign>> | null = null;
  private c: Campaign | null = null;
  private warp: Warp | null = null;
  /** 今の日付（日数） */
  private T = 0;
  /** 再生中か */
  private playing = false;
  /** 再生の速さ（0 → 1 になめらかに変える） */
  private speed = 0;
  /** ‹ › ・帯を押したときのなめらかな移動 */
  private seek: { from: number; to: number; t0: number; dur: number } | null = null;
  private raf = 0;
  private lastFrame = 0;
  private lastTrail = 0;
  /** 帯（通った道）を送った時刻 */
  private trailT = NaN;
  private trailSig = "";
  private battleCount = -1;
  private layersReady = false;
  private bar: HTMLElement;
  private frost: HTMLElement;
  private markers = new Map<string, { m: Marker; el: HTMLElement; s?: number; x?: number; y?: number }>();
  private flashes = new Map<number, Marker>();
  private phaseIdx = -1;
  private cardKey = "";
  /** 自分で地図の年を変えている間（sync で日付を動かさない） */
  private selfYear = false;
  /** 利用者が地図を動かした段階（その段階の間は自動で寄せない） */
  private userMovedPhase = -1;
  private following = false;
  readonly index = new Map<string, CampaignIndex>();
  /** 出来事の題 → 戦役 */
  readonly byEvent = new Map<string, CampaignIndex>();

  constructor(private d: CampaignDeps) {
    for (const c of d.idx.atlas.campaigns ?? []) {
      this.index.set(c.id, c);
      for (const e of c.events) if (!this.byEvent.has(e)) this.byEvent.set(e, c);
    }
    this.bar = document.createElement("div");
    this.bar.className = "person-bar cmp-bar";
    this.bar.hidden = true;
    this.bar.setAttribute("role", "group");
    this.bar.setAttribute("aria-label", "戦役の再生");
    document.querySelector("#map")!.appendChild(this.bar);
    this.bar.addEventListener("click", (e) => this.onControl(e));
    this.frost = document.createElement("div");
    this.frost.className = "cmp-frost";
    document.querySelector("#map")!.appendChild(this.frost);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.playing) this.pause();
    });
  }

  get id(): string | null {
    return this.c?.id ?? null;
  }
  get active(): boolean {
    return !!this.c;
  }
  get isPlaying(): boolean {
    return this.playing;
  }
  private get ml(): MLMap {
    return this.d.map.ml;
  }

  /** 人物が率いた戦役（人物のカード用） */
  ledBy(personId: string): CampaignIndex[] {
    return [...this.index.values()].filter((c) => c.leaders.includes(personId));
  }

  private load(): Promise<Map<string, Campaign>> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= fetch(`${this.d.base}data/campaigns.json`)
      .then((r) => r.json() as Promise<{ campaigns: Campaign[] }>)
      .then((j) => (this.data = new Map(j.campaigns.map((c) => [c.id, c]))));
    return this.loading;
  }

  /**
   * 戦役を選ぶ。year がその戦役の年なら、その年の最初の区切りから（なければ最初から）。
   * 地図の年を変える必要があれば、その年を返す
   */
  async enter(id: string, year: number, fit = true): Promise<number | null> {
    const [all] = await Promise.all([this.load(), this.d.map.ready]);
    const c = all.get(id);
    if (!c) return null;
    this.stopLoop();
    this.playing = false;
    this.seek = null;
    this.clearMap();
    this.c = c;
    this.warp = new Warp(c);
    this.ensureLayers();
    this.setStatic();
    const y0 = yearOfDay(c.t0);
    const y1 = yearOfDay(c.t1 - 1);
    let T = c.t0;
    if (year > y0 && year <= y1) T = this.stops().find((s) => yearOfDay(s) === year) ?? Date.UTC(year, 0, 1) / DAY;
    this.T = T;
    this.phaseIdx = -1;
    this.cardKey = "";
    this.userMovedPhase = -1;
    this.trailT = NaN;
    this.battleCount = -1;
    this.barBottomKey = -1;
    this.render(true);
    if (fit) this.fitAll();
    document.body.classList.add("campaign-mode");
    this.setVeil(true);
    const y = yearOfDay(T);
    return y !== year ? y : null;
  }

  exit() {
    this.stopLoop();
    this.playing = false;
    this.seek = null;
    this.clearMap();
    this.c = null;
    this.warp = null;
    this.bar.hidden = true;
    this.frost.style.opacity = "0";
    document.body.classList.remove("campaign-mode");
    this.setVeil(false);
  }
  /** 戦役の間は国の塗りを白っぽく沈め、軍の帯を地図の色から浮かせる */
  private setVeil(on: boolean) {
    if (this.layersReady && this.ml.getLayer("cmp-veil")) this.ml.setLayoutProperty("cmp-veil", "visibility", on ? "visible" : "none");
  }

  private clearMap() {
    if (this.layersReady) for (const id of Object.values(SRC)) (this.ml.getSource(id) as GeoJSONSource).setData(EMPTY);
    for (const { m } of this.markers.values()) m.remove();
    this.markers.clear();
    for (const m of this.flashes.values()) m.remove();
    this.flashes.clear();
  }

  // ---- 地図のレイヤー ----
  private ensureLayers() {
    if (this.layersReady) return;
    const m = this.ml;
    for (const id of Object.values(SRC)) m.addSource(id, { type: "geojson", data: EMPTY, tolerance: 0.15 });
    const before = m.getLayer("cities-dot") ? "cities-dot" : undefined;
    const lineLayout = { "line-cap": "round", "line-join": "round" } as const;
    if (m.getSource("pieces"))
      m.addLayer(
        { id: "cmp-veil", type: "fill", source: "pieces", layout: { visibility: "none" }, paint: { "fill-color": "#f7f3ea", "fill-opacity": 0.55 } },
        m.getLayer("lakes") ? "lakes" : before,
      );
    // これからの道：淡い点線
    m.addLayer(
      {
        id: "cmp-future",
        type: "line",
        source: SRC.future,
        layout: lineLayout,
        paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.8, 7, 1.6], "line-opacity": 0.22, "line-dasharray": [0.6, 2.4] },
      },
      before,
    );
    // 帯：にじんだ光（下）・白い縁・色の帯・退却の白い破線
    for (const [src, pre] of [
      [SRC.trail, "cmp-trail"],
      [SRC.head, "cmp-head"],
    ] as const) {
      m.addLayer(
        {
          id: `${pre}-glow`,
          type: "line",
          source: src,
          layout: lineLayout,
          paint: { "line-color": ["get", "color"], "line-width": widthExpr(8), "line-offset": offsetExpr(), "line-blur": 6, "line-opacity": ["case", ["==", ["get", "r"], 1], 0.12, 0.22] },
        },
        before,
      );
      m.addLayer(
        {
          id: `${pre}-casing`,
          type: "line",
          source: src,
          layout: lineLayout,
          paint: { "line-color": "#fffdf7", "line-width": widthExpr(2.2), "line-offset": offsetExpr(), "line-opacity": 0.85 },
        },
        before,
      );
      m.addLayer(
        {
          id: `${pre}-band`,
          type: "line",
          source: src,
          layout: lineLayout,
          paint: { "line-color": ["get", "fill"], "line-width": widthExpr(), "line-offset": offsetExpr(), "line-opacity": ["get", "a"] },
        },
        before,
      );
      m.addLayer(
        {
          id: `${pre}-retreat`,
          type: "line",
          source: src,
          filter: ["==", ["get", "r"], 1],
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: { "line-color": "#fffdf7", "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.6, 7, 1.4], "line-offset": offsetExpr(), "line-opacity": 0.75, "line-dasharray": [2, 2.5] },
        },
        before,
      );
    }
    // 終わった戦い：損害の大きさの丸（勝った側の色の縁）
    m.addLayer({
      id: "cmp-battle-dot",
      type: "circle",
      source: SRC.battles,
      filter: ["<=", ["get", "t0"], -1e9],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, ["*", ["get", "rad"], 0.55], 6, ["get", "rad"], 9, ["*", ["get", "rad"], 1.6]],
        "circle-color": ["get", "fill"],
        "circle-opacity": 0.85,
        "circle-stroke-color": ["get", "ring"],
        "circle-stroke-width": 2,
      },
    });
    m.addLayer({
      id: "cmp-battle-label",
      type: "symbol",
      source: SRC.battles,
      filter: ["<=", ["get", "t0"], -1e9],
      layout: {
        // 英語表記モードでは label_en（src/lang.ts）
        "text-field": ["get", isEn() ? "label_en" : "label"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 3, ["case", ["get", "major"], 11.5, 10], 7, ["case", ["get", "major"], 14, 12]],
        "text-variable-anchor": ["top", "bottom", "left", "right"],
        "text-radial-offset": 0.9,
        "text-optional": true,
        "symbol-sort-key": ["case", ["get", "major"], 0, 1],
        "text-padding": 2,
      },
      paint: { "text-color": "#3a2418", "text-halo-color": "rgba(255,253,247,.95)", "text-halo-width": 1.6 },
    });
    const f = this.ml.getLayer("cities-label") ? this.ml.getLayoutProperty("cities-label", "text-font") : null;
    if (Array.isArray(f)) m.setLayoutProperty("cmp-battle-label", "text-font", f);
    onLang(() => {
      if (m.getLayer("cmp-battle-label")) m.setLayoutProperty("cmp-battle-label", "text-field", ["get", isEn() ? "label_en" : "label"]);
    });
    // 利用者が地図を動かしたら、その段階の間は自動で寄せない
    m.on("movestart", (e: { originalEvent?: Event }) => {
      if (e.originalEvent && this.c) this.userMovedPhase = this.phaseIdx;
    });
    m.on("moveend", () => {
      if (this.c) this.placeFlashTags();
    });
    // 止まっている間に拡大・縮小したら、先頭の印の太さ・ずらしを帯に合わせ直す（1 フレームに 1 回）
    let zoomRaf = 0;
    m.on("zoom", () => {
      if (!this.c || this.raf || zoomRaf) return;
      zoomRaf = requestAnimationFrame(() => {
        zoomRaf = 0;
        if (this.c && !this.raf) this.render(false);
      });
    });
    this.layersReady = true;
  }

  /** 戦役の間は変わらない地物（これからの道・戦いの点） */
  private setStatic() {
    const c = this.c!;
    const future: Feature<LineString>[] = c.armies.map((a) => ({
      type: "Feature",
      properties: { color: a.color },
      geometry: { type: "LineString", coordinates: this.coords(a, 0, a.t.length - 1) },
    }));
    (this.ml.getSource(SRC.future) as GeoJSONSource).setData({ type: "FeatureCollection", features: future });
    const battles: Feature<Point>[] = c.battles.map((b, i) => {
      const loss = Object.values(b.losses ?? {}).reduce((x, y) => x + y, 0);
      const win = b.winner ? c.sides.find((s) => s.id === b.winner)?.color : null;
      const kindRad = b.kind === "battle" || b.kind === "siege" || b.kind === "sack" ? 5 : 3.5;
      return {
        type: "Feature",
        properties: {
          i,
          t0: b.t0,
          major: !!b.major,
          label: b.major ? b.name : "",
          label_en: b.major ? (b.en ?? b.name) : "",
          rad: loss ? clamp(3 + Math.sqrt(loss) / 22, 4, 13) : kindRad,
          fill: b.kind === "crossing" || b.kind === "treaty" || b.kind === "event" ? "#fffdf7" : "#5b1d14",
          ring: win ?? "#8a7a66",
        },
        geometry: { type: "Point", coordinates: b.at },
      };
    });
    (this.ml.getSource(SRC.battles) as GeoJSONSource).setData({ type: "FeatureCollection", features: battles });
  }

  /** 帯をずらす向き（最初の陣営は進む向きの右、ほかは左） */
  private sideSign(a: Army): number {
    return this.c!.sides[0]?.id === a.side ? 1 : -1;
  }

  private coords(a: Army, i0: number, i1: number): [number, number][] {
    const out: [number, number][] = [];
    for (let i = i0; i <= i1; i++) out.push([a.p[2 * i], a.p[2 * i + 1]]);
    return out;
  }

  // ---- その時刻の軍 ----
  private armyAt(a: Army, T: number): ArmyAt {
    const n = a.t.length;
    const off: ArmyAt = { on: false, alpha: 0, lon: a.p[0], lat: a.p[1], s: a.s[0], k: 0, f: 0, retreat: false, moving: false };
    if (!n || T < a.t[0]) return off;
    const last = a.t[n - 1];
    if (T >= last) {
      // 終わった軍：合流・解散なら少しの間で消える（見る時間で約 1 秒）
      let alpha = 1;
      if (a.end !== "hold") {
        const fadeDays = Math.max(0.6, this.daysPerSec(last) * 1.1);
        alpha = 1 - (T - last) / fadeDays;
        if (alpha <= 0) return off;
      }
      return { on: true, alpha, lon: a.p[2 * n - 2], lat: a.p[2 * n - 1], s: a.s[n - 1], k: n - 1, f: 0, retreat: !!a.r[n - 1], moving: false };
    }
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (a.t[mid] <= T) lo = mid;
      else hi = mid;
    }
    const dt = a.t[hi] - a.t[lo];
    const f = dt > 0 ? (T - a.t[lo]) / dt : 1;
    const lon = a.p[2 * lo] + (a.p[2 * hi] - a.p[2 * lo]) * f;
    const lat = a.p[2 * lo + 1] + (a.p[2 * hi + 1] - a.p[2 * lo + 1]) * f;
    const moving = a.p[2 * lo] !== a.p[2 * hi] || a.p[2 * lo + 1] !== a.p[2 * hi + 1];
    return { on: true, alpha: 1, lon, lat, s: a.s[lo] + (a.s[hi] - a.s[lo]) * f, k: lo, f, retreat: !!a.r[hi], moving };
  }

  /** その日付のあたりの再生の速さ（日/秒） */
  private daysPerSec(t: number): number {
    const w = this.warp!;
    const r = w.toReal(t);
    return Math.max(0.05, w.toDay(r + 0.5) - w.toDay(r - 0.5));
  }

  // ---- 描く ----
  /** 今の日付で地図を描き直す。full：帯も必ず送り直す */
  private render(full = false) {
    const c = this.c;
    if (!c || !this.layersReady) return;
    const T = this.T;
    const now = performance.now();
    const z = this.ml.getZoom();
    const zf = zoomFactor(z);
    const trailDue = full || !Number.isFinite(this.trailT) || now - this.lastTrail > 150 || T < this.trailT;
    const trailT = trailDue ? T : this.trailT;
    const trail: Feature<LineString>[] = [];
    const head: Feature<LineString>[] = [];
    const seg = (a: Army, i: number, alpha: number, p0: [number, number], p1: [number, number], s0: number, s1: number): Feature<LineString> => {
      const r = a.r[i + 1] ? 1 : 0;
      return {
        type: "Feature",
        properties: { w: widthOf((s0 + s1) / 2, c.scale), o: this.sideSign(a), color: a.color, fill: r ? shade(a.color, 0.42) : a.color, r, a: alpha },
        geometry: { type: "LineString", coordinates: [p0, p1] },
      };
    };
    let sig = "";
    for (const a of c.armies) {
      const at = this.armyAt(a, T);
      const mk = this.markers.get(a.id);
      if (!at.on && mk) {
        mk.m.remove();
        this.markers.delete(a.id);
      }
      if (T < a.t[0]) continue;
      // 合流・解散した軍も、通った道は残す
      const kNow = at.on ? at.k : a.t.length - 1;
      // 帯：trailT までの区間（帯の地物）と、trailT から今までの区間（先頭の地物）
      if (trailDue) {
        for (let i = 0; i < kNow; i++) {
          if (a.t[i + 1] === a.t[i] && a.p[2 * i] === a.p[2 * i + 2]) continue;
          trail.push(seg(a, i, 1, [a.p[2 * i], a.p[2 * i + 1]], [a.p[2 * i + 2], a.p[2 * i + 3]], a.s[i], a.s[i + 1]));
        }
      } else {
        const tr = this.armyAt(a, trailT);
        const kT = trailT < a.t[0] ? 0 : tr.on ? tr.k : a.t.length - 1;
        for (let i = kT; i < kNow; i++) {
          head.push(seg(a, i, 1, [a.p[2 * i], a.p[2 * i + 1]], [a.p[2 * i + 2], a.p[2 * i + 3]], a.s[i], a.s[i + 1]));
        }
      }
      sig += `${a.id}:${kNow};`;
      if (!at.on) continue;
      // 今いる区間の途中まで
      if (at.k < a.t.length - 1 && (at.lon !== a.p[2 * at.k] || at.lat !== a.p[2 * at.k + 1])) {
        head.push(seg(a, at.k, 1, [a.p[2 * at.k], a.p[2 * at.k + 1]], [at.lon, at.lat], a.s[at.k], at.s));
      }
      this.placeArmy(a, at, zf);
    }
    if (trailDue || full) this.declutter();
    if (trailDue && (full || sig !== this.trailSig)) {
      (this.ml.getSource(SRC.trail) as GeoJSONSource).setData({ type: "FeatureCollection", features: trail });
      this.trailSig = sig;
    }
    if (trailDue) {
      this.trailT = T;
      this.lastTrail = now;
    }
    (this.ml.getSource(SRC.head) as GeoJSONSource).setData({ type: "FeatureCollection", features: head });
    // 終わった戦い
    const nb = c.battles.filter((b) => b.t0 <= T + 1e-6).length;
    if (nb !== this.battleCount) {
      this.battleCount = nb;
      const filt = ["<=", ["get", "t0"], T + 1e-6];
      this.ml.setFilter("cmp-battle-dot", filt as never);
      this.ml.setFilter("cmp-battle-label", filt as never);
    }
    this.renderFlashes();
    this.renderFrost();
    this.renderBarLive();
    // 段階が変わった
    const pi = this.phaseAt(T);
    if (pi !== this.phaseIdx) {
      const prev = this.phaseIdx;
      this.phaseIdx = pi;
      if (this.following && prev >= 0 && pi >= 0 && this.userMovedPhase !== pi) this.fitPhase(pi);
    }
    // 地図の年
    const y = yearOfDay(T);
    if (y >= this.d.range[0] && y <= this.d.range[1] && y !== this.mapYear) {
      this.mapYear = y;
      this.selfYear = true;
      try {
        this.d.setYear(y);
      } finally {
        this.selfYear = false;
      }
    }
    // カード：段階・戦いが変わったら書き直し、それ以外は数字だけ
    const key = `${pi}|${this.activeBattle()}|${this.playing}`;
    if (key !== this.cardKey) {
      this.cardKey = key;
      this.d.changed();
    } else this.patchCard();
  }
  private mapYear = NaN;
  private barBottomKey = -1;
  private barBottom = 0;

  /** 軍の先頭（矢じり・名前・兵力） */
  private placeArmy(a: Army, at: ArmyAt, zf: number) {
    let mk = this.markers.get(a.id);
    if (!mk) {
      const el = document.createElement("div");
      el.className = `cmp-army${a.minor ? " minor" : ""}`;
      el.innerHTML = `<span class="ca-head"></span><span class="ca-tag"><b></b><i></i></span>`;
      const m = new maplibregl.Marker({ element: el, rotationAlignment: "viewport", pitchAlignment: "viewport" }).setLngLat([at.lon, at.lat]).addTo(this.ml);
      mk = { m, el };
      this.markers.set(a.id, mk);
    }
    mk.m.setLngLat([at.lon, at.lat]);
    mk.s = at.s;
    const el = mk.el;
    const wpx = Math.max(4, widthOf(at.s, this.c!.scale) * zf);
    el.style.setProperty("--c", at.retreat ? shade(a.color, 0.42) : a.color);
    el.style.setProperty("--w", `${wpx.toFixed(1)}px`);
    el.style.opacity = String(at.alpha);
    // 向き：区間の画面上の向き。帯と同じだけ右／左にずらす
    const kk = Math.min(at.k, a.t.length - 2);
    if (kk >= 0) {
      // 止まっている間は、直前に動いた区間の向き
      let j = kk;
      while (j > 0 && a.p[2 * j] === a.p[2 * j + 2] && a.p[2 * j + 1] === a.p[2 * j + 3]) j--;
      const p0 = this.ml.project([a.p[2 * j], a.p[2 * j + 1]]);
      const p1 = this.ml.project([a.p[2 * j + 2], a.p[2 * j + 3]]);
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy);
      if (len > 0.01) {
        el.style.setProperty("--ang", `${((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(1)}deg`);
        const off = this.sideSign(a) * (1 + (widthOf(at.s, this.c!.scale) * zf) / 2);
        mk.m.setOffset([(-dy / len) * off, (dx / len) * off]);
      }
    }
    el.classList.toggle("moving", at.moving);
    el.classList.toggle("retreat", at.retreat);
    const short = a.name.replace(/（.*?）/g, "");
    const b = el.querySelector("b")!;
    if (b.textContent !== short) b.textContent = short;
    const i = el.querySelector("i")!;
    const ps = people(Math.round(at.s / 100) * 100);
    if (i.textContent !== ps) i.textContent = ps;
  }

  /** 軍の札が重なったら、兵力の小さい軍の札から名前を消す（数字だけにする） */
  private declutter() {
    const boxes: [number, number, number, number][] = [];
    const hit = (b: [number, number, number, number]) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
    const list = [...this.markers.values()].sort((a, b) => (b.s ?? 0) - (a.s ?? 0));
    for (const mk of list) {
      const tag = mk.el.querySelector<HTMLElement>(".ca-tag");
      if (!tag) continue;
      const p = this.ml.project(mk.m.getLngLat());
      const off = mk.m.getOffset();
      const w = parseFloat(mk.el.style.getPropertyValue("--w")) || 8;
      const x = p.x + off.x + w / 2 + 9;
      const y = p.y + off.y - 9;
      const name = (mk.el.querySelector("b")?.textContent ?? "").length;
      const num = (mk.el.querySelector("i")?.textContent ?? "").length;
      const minor = mk.el.classList.contains("minor");
      const fs = minor ? 10 : 11;
      const full: [number, number, number, number] = [x, y, x + 16 + (minor ? 0 : name * fs + 5) + num * fs * 0.62, y + 18];
      const small: [number, number, number, number] = [x, y, x + 14 + num * fs * 0.62, y + 17];
      // 札ごと隠すと軍が分からなくなるので、兵力の数字は必ず残す。右でぶつかるなら左に出す
      const xl = p.x + off.x - w / 2 - 9;
      const fullL: [number, number, number, number] = [xl - (full[2] - full[0]), y, xl, y + 18];
      const smallL: [number, number, number, number] = [xl - (small[2] - small[0]), y, xl, y + 17];
      let crowd = false;
      let flip = false;
      if (!hit(full)) boxes.push(full);
      else if (!hit(fullL)) {
        boxes.push(fullL);
        flip = true;
      } else if (!hit(small)) {
        boxes.push(small);
        crowd = true;
      } else {
        boxes.push(smallL);
        crowd = flip = true;
      }
      mk.el.classList.toggle("crowd", crowd);
      mk.el.classList.toggle("flip", flip);
      // 軍の先頭の印も場所をとる
      boxes.push([p.x + off.x - 6, p.y + off.y - 6, p.x + off.x + 6, p.y + off.y + 6]);
    }
  }

  /** 戦いに差しかかったときの光 */
  private renderFlashes() {
    const c = this.c!;
    const w = this.warp!;
    const r = w.toReal(this.T);
    const want = new Set<number>();
    c.battles.forEach((b, i) => {
      if (r >= w.toReal(b.t0) - 0.15 && r <= w.toReal(b.t1) + (b.major ? 2.4 : 1.4)) want.add(i);
    });
    for (const [i, m] of this.flashes) {
      if (!want.has(i)) {
        m.remove();
        this.flashes.delete(i);
      }
    }
    for (const i of want) {
      if (this.flashes.has(i)) continue;
      const b = c.battles[i];
      const el = document.createElement("div");
      const win = b.winner ? c.sides.find((s) => s.id === b.winner) : null;
      el.className = `cmp-flash k-${b.kind}${b.major ? " major" : ""}`;
      el.style.setProperty("--c", win?.color ?? "#e0a030");
      el.innerHTML = `<span class="cf-burst"></span><span class="cf-ring"></span><span class="cf-ring r2"></span><span class="cf-core"></span><span class="cf-tag"><b>${esc(b.name)}</b><span>${esc(battleDays(b))}${b.result ? `・${esc(b.result)}` : win ? `・${esc(win.name.replace(/（.*?）/g, ""))}の勝利` : ""}</span></span>`;
      const m = new maplibregl.Marker({ element: el }).setLngLat(b.at).addTo(this.ml);
      this.flashes.set(i, m);
    }
    this.placeFlashTags();
  }
  /** 画面の端に近い戦いの札は内側へ、上の帯に近いときは下へ出す */
  private placeFlashTags() {
    if (!this.flashes.size) return;
    const box = this.ml.getContainer();
    const cw = box.clientWidth;
    const ch = box.clientHeight;
    // 上の帯の下端（大きさが変わったときだけ測る）
    if (this.barBottomKey !== cw * 10000 + ch) {
      this.barBottomKey = cw * 10000 + ch;
      this.barBottom = this.bar.hidden ? 0 : this.bar.getBoundingClientRect().bottom - box.getBoundingClientRect().top;
    }
    const topLimit = this.barBottom + 110;
    for (const [i, m] of this.flashes) {
      const q = this.ml.project(this.c!.battles[i].at);
      const el = m.getElement();
      el.classList.toggle("tag-left", q.x > cw * 0.62);
      el.classList.toggle("tag-right", q.x < cw * 0.3);
      el.classList.toggle("tag-below", q.y < topLimit);
    }
  }

  /** 寒さ：地図の縁の霜 */
  private renderFrost() {
    const c = this.c!;
    const tp = c.temps;
    let op = 0;
    if (tp?.length && this.T >= tp[0].t - 3) {
      const cNow = this.tempAt(this.T);
      if (cNow != null) op = clamp(-cNow / 38, 0, 1);
    }
    this.frost.style.opacity = (op * 0.85).toFixed(3);
  }
  private tempAt(T: number): number | null {
    const tp = this.c?.temps;
    if (!tp?.length || T < tp[0].t - 3) return null;
    if (T >= tp[tp.length - 1].t) return T > tp[tp.length - 1].t + 10 ? null : tp[tp.length - 1].c;
    for (let i = 1; i < tp.length; i++) {
      if (T <= tp[i].t) {
        const a = tp[i - 1];
        const b = tp[i];
        return a.c + ((b.c - a.c) * (T - a.t)) / (b.t - a.t || 1);
      }
    }
    return tp[0].c;
  }

  private phaseAt(T: number): number {
    const ps = this.c!.phases;
    let k = -1;
    for (let i = 0; i < ps.length; i++) if (ps[i].t0 <= T + 1e-6) k = i;
    return k;
  }

  /** 今、光っている戦い（いちばん新しいもの。なければ -1） */
  private activeBattle(): number {
    const c = this.c!;
    const w = this.warp!;
    const r = w.toReal(this.T);
    let best = -1;
    c.battles.forEach((b, i) => {
      if (r >= w.toReal(b.t0) - 0.15 && r <= w.toReal(b.t1) + (b.major ? 2.4 : 1.4)) best = i;
    });
    return best;
  }

  // ---- 再生の仕組み ----
  private loop = (now: number) => {
    this.raf = 0;
    if (!this.c) return;
    const dt = Math.min(0.1, (now - (this.lastFrame || now)) / 1000);
    if (now - this.lastFrame < 1000 / 31 && this.lastFrame) {
      this.raf = requestAnimationFrame(this.loop);
      return;
    }
    this.lastFrame = now;
    const w = this.warp!;
    if (this.seek) {
      const k = clamp((now - this.seek.t0) / this.seek.dur, 0, 1);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.T = w.toDay(this.seek.from + (this.seek.to - this.seek.from) * e);
      if (k >= 1) this.seek = null;
    } else {
      // 速さは指数関数で目標へ（再生の出入りをなめらかに）
      const target = this.playing ? 1 : 0;
      this.speed += (target - this.speed) * (1 - Math.exp(-dt / 0.28));
      if (Math.abs(target - this.speed) < 0.002) this.speed = target;
      const r = w.toReal(this.T) + dt * this.speed;
      this.T = w.toDay(r);
      if (r >= w.total) {
        this.T = this.c.t1 - 1e-3;
        this.playing = false;
        this.speed = 0;
        this.renderBar();
        this.d.changed();
      }
    }
    this.render();
    if (this.seek || this.speed > 0 || this.playing) this.raf = requestAnimationFrame(this.loop);
  };
  private startLoop() {
    if (this.raf || document.hidden) return;
    this.lastFrame = 0;
    this.raf = requestAnimationFrame(this.loop);
  }
  private stopLoop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.speed = 0;
  }

  togglePlay() {
    if (this.playing) this.pause();
    else this.play();
  }
  play() {
    const c = this.c;
    if (!c) return;
    this.seek = null;
    if (this.T >= c.t1 - 0.01) {
      this.T = c.t0;
      this.trailT = NaN;
      this.render(true);
      this.fitPhase(0);
    } else if (this.phaseIdx >= 0 && this.userMovedPhase !== this.phaseIdx) this.fitPhase(this.phaseIdx);
    this.playing = true;
    this.following = true;
    this.userMovedPhase = -1;
    if (reduceMotion()) this.speed = 1;
    this.renderBar();
    this.d.changed();
    this.startLoop();
  }
  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.renderBar();
    this.d.changed();
    this.startLoop(); // 速さを 0 までなめらかに落とす
  }

  /** 区切り（段階の始まり・戦い）の日付の一覧 */
  private stops(major = false): number[] {
    const c = this.c!;
    const xs = major ? c.phases.filter((p) => p.major).map((p) => p.t0) : [...c.phases.map((p) => p.t0), ...c.battles.map((b) => b.t0)];
    xs.sort((a, b) => a - b);
    const out: number[] = [];
    for (const x of xs) if (!out.length || x - out[out.length - 1] > 0.5) out.push(x);
    return out;
  }

  /** 次／前の区切りへ（Shift+←→ は全部、⌘←→ は大きな段階だけ） */
  step(dir: -1 | 1, major = false) {
    const c = this.c;
    if (!c) return;
    this.playing = false;
    const base = this.seek ? this.warp!.toDay(this.seek.to) : this.T;
    const xs = this.stops(major);
    const t = dir > 0 ? xs.find((x) => x > base + 0.3) : [...xs].reverse().find((x) => x < base - 0.3);
    if (t == null) {
      if (dir > 0) this.seekTo(c.t1 - 1e-3);
      return;
    }
    this.seekTo(t);
    const pi = this.phaseAtT(t);
    if (pi >= 0) {
      this.following = false;
      this.fitPhase(pi);
    }
  }
  private phaseAtT(t: number): number {
    const ps = this.c!.phases;
    let k = -1;
    for (let i = 0; i < ps.length; i++) if (ps[i].t0 <= t + 1e-6) k = i;
    return k;
  }

  /** その日付へなめらかに移る（見る時間の上で、最長 1.8 秒） */
  seekTo(t: number) {
    const w = this.warp;
    if (!w) return;
    const from = w.toReal(this.T);
    const to = w.toReal(t);
    if (reduceMotion()) {
      this.T = t;
      this.seek = null;
      this.render();
      this.renderBar();
      return;
    }
    this.seek = { from, to, t0: performance.now(), dur: clamp(Math.abs(to - from) * 180, 450, 1800) };
    this.renderBar();
    this.startLoop();
  }

  /** ダイヤルの下の一行：今の段階の名前（その年が戦役の中なら） */
  caption(year: number): string | null {
    const c = this.c;
    if (!c || year !== yearOfDay(this.T)) return null;
    const ph = c.phases[this.phaseIdx];
    return ph ? ph.title : c.name;
  }

  /** 年が変わったとき（main.ts の updateUi から）。ほかの操作で年が変わったら、その年の最初の区切りへ移る */
  sync(year: number) {
    if (!this.c) return;
    document.body.classList.add("campaign-mode");
    if (!this.selfYear && year !== yearOfDay(this.T)) {
      const c = this.c;
      this.playing = false;
      this.seek = null;
      this.mapYear = year;
      const y0 = yearOfDay(c.t0);
      const y1 = yearOfDay(c.t1 - 1);
      const t = year < y0 ? c.t0 : year > y1 ? c.t1 - 1e-3 : (this.stops().find((s) => yearOfDay(s) === year) ?? Date.UTC(year, 0, 1) / DAY);
      this.T = t;
      this.render(true);
    }
    this.renderBar();
  }

  // ---- 地図の寄せ方 ----
  fitAll() {
    const c = this.c;
    if (!c) return;
    const pts: [number, number][] = [];
    for (const a of c.armies) if (!a.minor) for (let i = 0; i < a.t.length; i++) pts.push([a.p[2 * i], a.p[2 * i + 1]]);
    for (const b of c.battles) if (b.major) pts.push(b.at);
    this.fit(pts, 6, 1100);
  }
  /** 段階の間に軍が動く範囲が見えるように */
  private fitPhase(pi: number) {
    const c = this.c!;
    const p = c.phases[pi];
    if (!p) return;
    // 主な軍のうち、この段階に動いた軍だけで範囲を決める（遠くで動かない別動隊に引っぱられないように）
    const collect = (strict: boolean) => {
      const pts: [number, number][] = [];
      for (const a of c.armies) {
        if (strict && a.minor) continue;
        const own: [number, number][] = [];
        for (let i = 0; i < a.t.length; i++) if (a.t[i] >= p.t0 && a.t[i] <= p.t1) own.push([a.p[2 * i], a.p[2 * i + 1]]);
        for (const t of [p.t0, p.t1]) {
          const at = this.armyAt(a, t);
          if (at.on && at.alpha > 0.5) own.push([at.lon, at.lat]);
        }
        if (strict && !own.some((q) => Math.abs(q[0] - own[0][0]) + Math.abs(q[1] - own[0][1]) > 0.05)) continue;
        pts.push(...own);
      }
      const bs = c.battles.filter((b) => b.t0 >= p.t0 && b.t0 <= p.t1);
      const major = bs.filter((b) => b.major);
      for (const b of strict && major.length ? major : bs) pts.push(b.at);
      return pts;
    };
    let pts = collect(true);
    if (pts.length < 2) pts = collect(false);
    if (pts.length) this.fit(pts, 7, 1500, 3);
  }
  private fit(pts: [number, number][], maxZoom: number, duration: number, minSpan = 0) {
    const m = this.ml;
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let n = -Infinity;
    for (const [lon, lat] of pts) {
      w = Math.min(w, lon);
      e = Math.max(e, lon);
      s = Math.min(s, lat);
      n = Math.max(n, lat);
    }
    if (e - w < minSpan) {
      const k = (e + w) / 2;
      w = k - minSpan / 2;
      e = k + minSpan / 2;
    }
    if (n - s < minSpan * 0.6) {
      const k = (n + s) / 2;
      s = k - minSpan * 0.3;
      n = k + minSpan * 0.3;
    }
    const avoid = this.d.avoid();
    const top = this.bar.hidden ? 60 : this.bar.getBoundingClientRect().bottom - m.getContainer().getBoundingClientRect().top + 16;
    // 軍の札は先頭の右に出るので、右は広めにあける
    const cw = m.getContainer().clientWidth;
    const padding = { top: Math.max(60, top) + 50, right: Math.round(Math.min(150, cw * 0.22)) + 30, bottom: 40 + avoid.bottom, left: Math.max(90, 40 + avoid.left) };
    const cam = m.cameraForBounds(
      [
        [w, Math.max(-85, s)],
        [e, Math.min(85, n)],
      ],
      { padding, maxZoom },
    );
    if (!cam) return;
    m.easeTo({ ...cam, duration: reduceMotion() ? 0 : duration, essential: true, easing: (k) => 1 - Math.pow(1 - k, 3) });
  }

  // ---- 操作 ----
  private onControl(e: Event) {
    const t = e.target as Element;
    const strip = t.closest<HTMLElement>(".cb-strip");
    if (strip && this.c) {
      const r = strip.getBoundingClientRect();
      const k = clamp(((e as MouseEvent).clientX - r.left) / r.width, 0, 1);
      this.playing = false;
      this.following = false;
      this.seekTo(this.warp!.toDay(k * this.warp!.total));
      return;
    }
    const b = t.closest<HTMLElement>("[data-cp]");
    if (!b) return;
    e.preventDefault();
    const act = b.dataset.cp;
    if (act === "play") this.togglePlay();
    else if (act === "prev" || act === "next") this.step(act === "prev" ? -1 : 1);
    else if (act === "close") this.d.exit();
    else if (act === "name") this.d.showCard();
    else if (act === "fit") this.fitAll();
    else if (act === "phase" || act === "battle") {
      const c = this.c!;
      const i = Number(b.dataset.i);
      const t = act === "phase" ? c.phases[i]?.t0 : c.battles[i]?.t0;
      if (t == null) return;
      this.playing = false;
      this.following = false;
      this.seekTo(t);
      const pi = this.phaseAtT(t);
      if (pi >= 0) this.fitPhase(pi);
    }
  }
  /** カードの中の操作（再生・段階の一覧）も同じ処理で受ける */
  handleCardClick(e: Event): boolean {
    const b = (e.target as Element).closest<HTMLElement>("[data-cp]");
    if (!b || !b.closest(".polity-card.campaign")) return false;
    this.onControl(e);
    return true;
  }

  // ---- 画面上部のバー ----
  private displayPrec(): Prec {
    const c = this.c!;
    const bi = this.activeBattle();
    if (bi >= 0 && c.battles[bi].prec === "day") return "day";
    const p = c.phases[Math.max(0, this.phaseAt(this.T))];
    return p?.prec ?? "day";
  }
  private dateText(): string {
    return formatDay(this.T, this.displayPrec());
  }

  private renderBar() {
    const c = this.c;
    if (!c) return;
    const w = this.warp!;
    const total = w.total;
    const pct = (t: number) => ((w.toReal(t) / total) * 100).toFixed(2);
    const phases = c.phases
      .map((p, i) => `<i class="cb-ph${p.major ? " major" : ""}${i % 2 ? " odd" : ""}" style="left:${pct(p.t0)}%;width:${(+pct(p.t1) - +pct(p.t0)).toFixed(2)}%" title="${esc(p.title)}"></i>`)
      .join("");
    const ticks = c.battles
      .filter((b) => b.kind !== "event" && b.kind !== "treaty")
      .map((b) => {
        const win = b.winner ? c.sides.find((s) => s.id === b.winner)?.color : "#8a7a66";
        return `<i class="cb-bt${b.major ? " major" : ""}" style="left:${pct((b.t0 + b.t1) / 2)}%;--c:${win}" title="${esc(b.name)}"></i>`;
      })
      .join("");
    const side0 = c.sides[0]?.color ?? "#777";
    this.bar.hidden = false;
    this.bar.style.setProperty("--rc", side0);
    this.bar.innerHTML = `
      <button type="button" class="pb-name" data-cp="name" title="${esc(c.name)}のカードを開く"><i class="cb-icon" aria-hidden="true"></i><b>${esc(c.name)}</b><span class="pb-status cb-date">${esc(this.dateText())}</span></button>
      <span class="pb-ctrl">
        <button type="button" data-cp="prev" aria-label="前の区切りへ" title="前の区切り（段階・戦い）へ（Shift+←）">‹</button>
        <button type="button" data-cp="play" class="pb-play${this.playing ? " on" : ""}" aria-label="${this.playing ? "止める" : "再生"}" title="${this.playing ? "止める" : "再生"}（Space）">${this.playing ? "❚❚" : "▶"}</button>
        <button type="button" data-cp="next" aria-label="次の区切りへ" title="次の区切り（段階・戦い）へ（Shift+→）">›</button>
        <button type="button" data-cp="fit" aria-label="戦役の全体を見る" title="戦役の全体を見る">⤢</button>
        <button type="button" data-cp="close" class="pb-close" aria-label="戦役の再生を閉じる" title="閉じる（Esc）">×</button>
      </span>
      <span class="cb-strip" role="slider" aria-label="戦役の時間" aria-valuetext="${esc(this.dateText())}">${phases}${ticks}<i class="cb-now" style="left:${pct(this.T)}%"></i></span>`;
    this.barNow = this.bar.querySelector(".cb-now");
    this.barDate = this.bar.querySelector(".cb-date");
  }
  private barNow: HTMLElement | null = null;
  private barDate: HTMLElement | null = null;
  private renderBarLive() {
    if (!this.barNow || !this.c) return;
    const w = this.warp!;
    this.barNow.style.left = `${((w.toReal(this.T) / w.total) * 100).toFixed(2)}%`;
    const d = this.dateText();
    if (this.barDate && this.barDate.textContent !== d) this.barDate.textContent = d;
  }

  // ---- カード（国のカードと同じ、地図の左下に浮かぶカード） ----
  renderCard() {
    const c = this.c;
    if (!c) return;
    const T = this.T;
    const pi = Math.max(0, this.phaseAt(T));
    const ph = c.phases[pi];
    const side0 = c.sides[0]?.color ?? "#777";
    const years = `${yearOfDay(c.t0)}${yearOfDay(c.t1 - 1) !== yearOfDay(c.t0) ? `–${yearOfDay(c.t1 - 1)}` : ""}年`;
    const head = `<span class="swatch big cmp-swatch" aria-hidden="true" style="--a:${esc(c.sides[0]?.color)};--b:${esc(c.sides[1]?.color)}"></span>
      <div><h2>${esc(c.name)}</h2>
      <div class="meta">${esc(years)}${c.war ? ` ・ ${esc(c.war)}` : ""}</div></div>`;
    const peek = `<div class="pk-line"><b class="cp-date">${esc(this.dateText())}</b> ${esc(ph?.title ?? "")}</div>`;
    let body = "";
    body += `<div class="cp-now"><div class="cp-now-head"><b class="cp-date">${esc(this.dateText())}</b><span class="cp-phase">${esc(ph?.title ?? "")}</span></div>${ph?.text ? `<p>${escY(ph.text)}</p>` : ""}</div>`;
    const bi = this.activeBattle();
    if (bi >= 0) body += this.battleHtml(c.battles[bi]);
    body += `<div class="pp-actions">
        <button type="button" data-cp="prev" aria-label="前の区切りへ">‹</button>
        <button type="button" data-cp="play" class="pp-play${this.playing ? " on" : ""}">${this.playing ? "❚❚ 止める" : "▶ 再生"}</button>
        <button type="button" data-cp="next" aria-label="次の区切りへ">›</button>
      </div>`;
    // 気温
    const tc = this.tempAt(T);
    body += `<div class="cp-temp"${tc == null ? " hidden" : ""}><span class="cp-thermo"><i style="width:${tc == null ? 0 : clamp((-tc / 40) * 100, 0, 100).toFixed(0)}%"></i></span><span class="cp-temp-v">${tc == null ? "" : `気温 ${Math.round(tc)}℃`}</span><span class="muted">（ミナールの図による）</span></div>`;
    // 軍の兵力
    body += `<h3>軍と兵力</h3><ul class="cp-armies">${c.armies
      .map((a) => `<li data-army="${esc(a.id)}" style="--c:${esc(a.color)}"><span class="ca-name"><i></i>${esc(a.name)}</span><span class="ca-bar"><i></i></span><span class="ca-n"></span></li>`)
      .join("")}</ul>`;
    body += `<div class="cp-key">${c.sides.map((s) => `<span><i style="background:${esc(s.color)}"></i>${esc(s.name)}</span>`).join("")}<span><i class="retreat"></i>退却</span><span><i class="scale" style="width:${(widthOf(c.scale / 4, c.scale) - 1.2).toFixed(0)}px"></i>帯の幅＝${esc(people(c.scale / 4))}人</span><span class="muted">地図の国の色はその年の終わりの状態（戦いの前に占領が出ることがある）</span></div>`;
    // 段階と戦いの一覧
    body += `<h3>経過</h3><ol class="cp-phases">${c.phases
      .map((p, i) => {
        const cls = i === pi ? "now" : i < pi ? "past" : "future";
        const bs = c.battles
          .map((b, j) => ({ b, j }))
          .filter(({ b }) => b.t0 >= p.t0 && b.t0 < p.t1 && b.kind !== "event")
          .map(({ b, j }) => `<a href="#" data-cp="battle" data-i="${j}" class="cp-bt${b.major ? " major" : ""}${b.t0 <= T ? " done" : ""}">${esc(b.name)}</a>`)
          .join("");
        return `<li class="${cls}${p.major ? " major" : ""}"><a href="#" data-cp="phase" data-i="${i}"><span class="ps-year">${esc(formatDay(p.t0, p.prec))}</span><span class="ps-place">${esc(p.title)}</span></a>${bs ? `<div class="cp-bts">${bs}</div>` : ""}</li>`;
      })
      .join("")}</ol>`;
    body += `<p class="pp-summary">${escY(c.summary)}</p>`;
    if (c.note) body += `<p class="cp-note">${esc(c.note)}</p>`;
    body += `<p class="cp-note">日付は${esc(c.calendar ?? "史料の暦")}。</p>`;
    body += `<details class="cp-src"><summary>出典</summary><ul>${c.sources.map((s) => `<li>${/^https?:/.test(s) ? `<a href="${esc(s)}" target="_blank" rel="noopener">${esc(decodeURIComponent(s.replace(/^https?:\/\//, "")))}</a>` : esc(s)}</li>`).join("")}</ul></details>`;
    this.d.panel.renderCustom(`campaign:${c.id}`, head, peek, body, "campaign", { "--rc": side0 });
    this.patchCard();
  }

  private battleHtml(b: Battle): string {
    const c = this.c!;
    const win = b.winner ? c.sides.find((s) => s.id === b.winner) : null;
    const kindName: Record<string, string> = { battle: "戦い", siege: "包囲", sack: "攻略・破壊", fire: "大火", crossing: "渡河", treaty: "条約・協定", event: "できごと" };
    let rows = "";
    const sides = c.sides.filter((s) => b.strength?.[s.id] != null || b.losses?.[s.id] != null);
    if (sides.length) {
      const max = Math.max(1, ...sides.map((s) => b.strength?.[s.id] ?? b.losses?.[s.id] ?? 0));
      rows = `<div class="cb-forces">${sides
        .map((s) => {
          const st = b.strength?.[s.id];
          const lo = b.losses?.[s.id];
          const full = st ?? lo ?? 0;
          return `<div class="cf-row" style="--c:${esc(s.color)}"><span class="cf-side">${esc(s.name.replace(/（.*?）/g, ""))}</span><span class="cf-bar" style="width:${((full / max) * 100).toFixed(1)}%"><i style="width:${st && lo ? ((lo / st) * 100).toFixed(1) : lo ? 100 : 0}%"></i></span><span class="cf-n">${st ? `${people(st)}` : ""}${lo ? `<span class="cf-loss">損害 ${people(lo)}</span>` : ""}</span></div>`;
        })
        .join("")}</div>`;
    }
    return `<div class="cp-battle k-${esc(b.kind)}" style="--c:${esc(win?.color ?? "#a0782a")}">
      <div class="cpb-head"><span class="cpb-kind">${esc(kindName[b.kind] ?? b.kind)}</span><b>${esc(b.name)}</b><span class="cpb-date">${esc(battleDays(b))}</span></div>
      ${b.result || win ? `<div class="cpb-result">${esc(b.result ?? `${win!.name.replace(/（.*?）/g, "")}の勝利`)}</div>` : ""}
      ${rows}
      ${b.text ? `<p>${escY(b.text)}</p>` : ""}
      ${b.event && b.ey ? `<p class="pp-ev"><a href="#" class="ylink" data-year="${b.ey}">${b.ey}</a> ${esc(b.event)}</p>` : ""}
    </div>`;
  }

  /** カードの数字（日付・兵力・気温）だけを書きかえる */
  private patchCard() {
    const c = this.c;
    if (!c) return;
    const card = document.querySelector<HTMLElement>(".polity-card.campaign");
    if (!card) return;
    const d = this.dateText();
    for (const el of card.querySelectorAll<HTMLElement>(".cp-date")) if (el.textContent !== d) el.textContent = d;
    for (const li of card.querySelectorAll<HTMLElement>(".cp-armies li")) {
      const a = c.armies.find((x) => x.id === li.dataset.army);
      if (!a) continue;
      const at = this.armyAt(a, this.T);
      const on = at.on && at.alpha > 0.3;
      li.classList.toggle("off", !on);
      li.classList.toggle("retreat", on && at.retreat);
      const bar = li.querySelector<HTMLElement>(".ca-bar i")!;
      bar.style.width = `${on ? clamp((at.s / c.scale) * 100, 0.5, 100).toFixed(1) : 0}%`;
      const n = li.querySelector<HTMLElement>(".ca-n")!;
      const txt = on ? `${people(Math.round(at.s / 100) * 100)}` : at.on || this.T > a.t[a.t.length - 1] ? "—" : "まだ";
      if (n.textContent !== txt) n.textContent = txt;
    }
    const tc = this.tempAt(this.T);
    const tEl = card.querySelector<HTMLElement>(".cp-temp");
    if (tEl) {
      tEl.hidden = tc == null;
      if (tc != null) {
        tEl.querySelector<HTMLElement>(".cp-thermo i")!.style.width = `${clamp((-tc / 40) * 100, 0, 100).toFixed(0)}%`;
        tEl.querySelector<HTMLElement>(".cp-temp-v")!.textContent = `気温 ${Math.round(tc)}℃`;
      }
    }
  }

  /** 確認用 */
  debugState() {
    return { id: this.id, T: this.T, date: this.c ? formatDay(this.T) : null, playing: this.playing, phase: this.phaseIdx, real: this.warp?.toReal(this.T), total: this.warp?.total };
  }
  /** 確認用：日付を直接置く（撮影用） */
  debugSet(dateOrReal: number | string) {
    if (!this.c) return;
    const w = this.warp!;
    if (typeof dateOrReal === "string") {
      const [y, m, d] = dateOrReal.split("-").map(Number);
      this.T = Date.UTC(y, (m ?? 1) - 1, d ?? 1) / DAY;
    } else this.T = w.toDay(dateOrReal);
    this.playing = false;
    this.seek = null;
    this.render(true);
    this.renderBar();
  }
  debugFitPhase() {
    if (this.c) this.fitPhase(Math.max(0, this.phaseAt(this.T)));
  }
}
