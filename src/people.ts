// 「人物の一生」：人物を選ぶと、地図にその人の道筋（生地 → 主な滞在地 → 没地）を線で描く。
// 線はその時の役割（皇帝・征服・航海・旅・布教・流刑など）の色で、すでに通った道は明るく、これからの道は淡い破線。
// 今の年にいる場所が光り、再生すると立ち寄り先を1つずつたどって年が進む（国境も一緒に変わる）。
//
// 道筋の本体（public/data/people.json）は、人物を選んだときに初めて読む（最初の読み込みを重くしない）。
// 年を動かしたときの仕事は「今どの立ち寄り先か」を二分探索し、変わったときだけレイヤーの filter を替える程度。

import type { FeatureCollection, LineString, MultiLineString, Point, Feature } from "geojson";
import type { GeoJSONSource, Map as MLMap, Marker } from "maplibre-gl";
import * as maplibregl from "maplibre-gl";
import type { AtlasIndex, PersonIndex } from "./data";
import type { AtlasMap } from "./map";
import { escY, type Panel } from "./panel";
import { imageSlot, wikiRefs } from "./images";
import { isEn, onLang } from "./lang";
import "./people.css";

/** 役割ごとの色と名前（tools/people.mjs の ROLES と同じ並び） */
export const ROLE_STYLE: Record<string, { color: string; name: string }> = {
  ruler: { color: "#c9971a", name: "君主・皇帝" },
  conquest: { color: "#cf3a2c", name: "征服・戦い" },
  voyage: { color: "#1b86c9", name: "航海・探検" },
  travel: { color: "#1f9a68", name: "旅・巡礼" },
  trade: { color: "#e07a1a", name: "商人・使者" },
  faith: { color: "#8a56d2", name: "宗教・布教" },
  study: { color: "#4b55c8", name: "学問・修業" },
  politics: { color: "#cc3d86", name: "政治・運動" },
  exile: { color: "#6e7480", name: "流刑・亡命・投獄" },
  youth: { color: "#a38660", name: "生い立ち" },
};
const roleColor = (r: string) => ROLE_STYLE[r]?.color ?? "#777";

interface Stop {
  y0: number;
  y1: number;
  place: string;
  /** 英語表記（英語表記モードの地図のラベル） */
  place_en?: string;
  at: [number, number];
  text?: string;
  role: string;
  label?: string;
  event?: string;
  polity?: string;
  sea?: boolean;
  major?: boolean;
}
interface Role {
  from: number;
  to?: number;
  role: string;
  label: string;
}
interface Person {
  id: string;
  name: string;
  born: number;
  died: number;
  summary?: string;
  roles: Role[];
  stops: Stop[];
  /** 立ち寄り先 i に着くまでの道（経度は続けてある。日付変更線で分けて描く） */
  legs: [number, number][][];
  source?: string | string[];
}

export interface PersonDeps {
  map: AtlasMap;
  idx: AtlasIndex;
  panel: Panel;
  base: string;
  range: [number, number];
  /** 年を移す（main.ts の setYear。同じ年なら何もしない） */
  setYear(y: number): void;
  /** カードに隠れる部分（main.ts の cardAvoid） */
  avoid(): { left: number; bottom: number };
  /** 状態が変わった（URL・カードを書き直す） */
  changed(): void;
  /** 人物の名前（バー）を押した：国の選択をやめて人物のカードに戻す */
  showCard(): void;
  /** × で閉じた */
  exit(): void;
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const SRC = { legs: "pp-legs", head: "pp-head", stops: "pp-stops" } as const;
const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 経度を続けた点列を、±180 度で切って [-180, 180] に収めた線の集まりにする */
function splitAntimeridian(coords: [number, number][]): [number, number][][] {
  const out: [number, number][][] = [];
  let cur: [number, number][] = [];
  const band = (lon: number) => Math.floor((lon + 180) / 360);
  for (let i = 0; i < coords.length; i++) {
    const p = coords[i];
    if (i > 0) {
      const q = coords[i - 1];
      const bq = band(q[0]);
      const bp = band(p[0]);
      if (bp !== bq) {
        // 境目（-180 + 360k）で切る
        const edge = (Math.max(bp, bq) * 360) - 180;
        const t = (edge - q[0]) / (p[0] - q[0]);
        const lat = q[1] + (p[1] - q[1]) * t;
        cur.push([edge - bq * 360, lat]);
        out.push(cur);
        cur = [[edge - bp * 360, lat]];
      }
    }
    cur.push([p[0] - band(p[0]) * 360, p[1]]);
  }
  if (cur.length) out.push(cur);
  return out.filter((l) => l.length > 1);
}

const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** 線の長さ（度。経緯度の平面での目安） */
function lineLen(c: [number, number][]): number {
  let s = 0;
  for (let i = 1; i < c.length; i++) s += Math.hypot((c[i][0] - c[i - 1][0]) * Math.cos((c[i][1] * Math.PI) / 180), c[i][1] - c[i - 1][1]);
  return s;
}
/** 線の途中（0〜1）までの点列 */
function lineCut(c: [number, number][], t: number): [number, number][] {
  if (t >= 1) return c;
  const total = lineLen(c);
  let need = total * t;
  const out: [number, number][] = [c[0]];
  for (let i = 1; i < c.length; i++) {
    const a = c[i - 1];
    const b = c[i];
    const d = Math.hypot((b[0] - a[0]) * Math.cos((b[1] * Math.PI) / 180), b[1] - a[1]);
    if (d >= need) {
      const k = d ? need / d : 0;
      out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
      return out;
    }
    need -= d;
    out.push(b);
  }
  return out;
}

export class PersonMode {
  private data: Map<string, Person> | null = null;
  private loading: Promise<Map<string, Person>> | null = null;
  private person: Person | null = null;
  /** 今いる立ち寄り先（-1：生まれる前） */
  private cur = -1;
  /** 再生・立ち寄り先の一覧から選んだ立ち寄り先（同じ年に複数あるとき、その年の最後ではなくこれを使う） */
  private pin: number | null = null;
  private year = 0;
  private layersReady = false;
  private marker: Marker | null = null;
  private markerEl: HTMLElement | null = null;
  private bar: HTMLElement;
  private anim = 0;
  private playTimer = 0;
  private playing = false;
  private scrolledKey = "";
  readonly index = new Map<string, PersonIndex>();

  constructor(private d: PersonDeps) {
    for (const p of d.idx.atlas.people ?? []) this.index.set(p.id, p);
    this.bar = document.createElement("div");
    this.bar.className = "person-bar";
    this.bar.hidden = true;
    this.bar.setAttribute("role", "group");
    this.bar.setAttribute("aria-label", "人物の一生");
    document.querySelector("#map")!.appendChild(this.bar);
    this.bar.addEventListener("click", (e) => this.onControl(e));
  }

  get id(): string | null {
    return this.person?.id ?? null;
  }
  get active(): boolean {
    return !!this.person;
  }
  get isPlaying(): boolean {
    return this.playing;
  }

  private load(): Promise<Map<string, Person>> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= fetch(`${this.d.base}data/people.json`)
      .then((r) => r.json() as Promise<{ people: Person[] }>)
      .then((j) => (this.data = new Map(j.people.map((p) => [p.id, p]))));
    return this.loading;
  }

  /**
   * 人物を選ぶ。今の年がその人の一生の外なら、生まれた年（最初の立ち寄り先）へ移す年を返す（年はそのまま使えるなら null）。
   * fit：道筋全体が見えるように地図を寄せる
   */
  async enter(id: string, year: number, fit = true): Promise<number | null> {
    const [all] = await Promise.all([this.load(), this.d.map.ready]);
    const p = all.get(id);
    if (!p) return null;
    this.stopPlay();
    this.person = p;
    this.pin = null;
    this.cur = -2; // 次の sync で必ず描き直す
    this.ensureLayers();
    this.setLegData();
    const s0 = p.stops[0]?.y0 ?? p.born;
    const target = year < s0 || year > p.died ? s0 : null;
    this.year = target ?? year;
    if (fit) this.fitAll();
    return target;
  }

  exit() {
    this.stopPlay();
    this.person = null;
    this.pin = null;
    this.cur = -1;
    if (this.layersReady) {
      const m = this.ml;
      (m.getSource(SRC.legs) as GeoJSONSource).setData(EMPTY);
      (m.getSource(SRC.stops) as GeoJSONSource).setData(EMPTY);
      (m.getSource(SRC.head) as GeoJSONSource).setData(EMPTY);
    }
    this.marker?.remove();
    this.marker = null;
    this.bar.hidden = true;
    document.body.classList.remove("person-mode");
  }

  private get ml(): MLMap {
    return this.d.map.ml;
  }

  // ---- 地図のレイヤー ----
  private ensureLayers() {
    if (this.layersReady) return;
    const m = this.ml;
    for (const id of Object.values(SRC)) m.addSource(id, { type: "geojson", data: EMPTY, tolerance: 0.2 });
    // 国名・都市名より下（線が地名を隠さない）。なければいちばん上
    const before = m.getLayer("cities-dot") ? "cities-dot" : undefined;
    const lineLayout = { "line-cap": "round", "line-join": "round" } as const;
    // これからの道：淡い破線
    m.addLayer(
      {
        id: "pp-future",
        type: "line",
        source: SRC.legs,
        filter: ["==", ["get", "i"], -99],
        layout: lineLayout,
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1.1, 6, 2],
          "line-opacity": 0.55,
          "line-dasharray": [1.2, 2.2],
        },
      },
      before,
    );
    // 通った道：ぼかした光（下）＋白い縁＋色の線
    m.addLayer(
      {
        id: "pp-glow",
        type: "line",
        source: SRC.legs,
        filter: ["==", ["get", "i"], -99],
        layout: lineLayout,
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 6, 6, 12],
          "line-blur": ["interpolate", ["linear"], ["zoom"], 1, 4, 6, 8],
          "line-opacity": 0.32,
        },
      },
      before,
    );
    m.addLayer(
      {
        id: "pp-casing",
        type: "line",
        source: SRC.legs,
        filter: ["==", ["get", "i"], -99],
        layout: lineLayout,
        paint: { "line-color": "#fffdf7", "line-width": ["interpolate", ["linear"], ["zoom"], 1, 3.2, 6, 5.4], "line-opacity": 0.9 },
      },
      before,
    );
    m.addLayer(
      {
        id: "pp-past",
        type: "line",
        source: SRC.legs,
        filter: ["==", ["get", "i"], -99],
        layout: lineLayout,
        paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1.8, 6, 3.2] },
      },
      before,
    );
    // 今たどっている道（再生中に少しずつ伸びる）
    m.addLayer(
      {
        id: "pp-head-glow",
        type: "line",
        source: SRC.head,
        layout: lineLayout,
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 9, 6, 16],
          "line-blur": ["interpolate", ["linear"], ["zoom"], 1, 6, 6, 10],
          "line-opacity": 0.45,
        },
      },
      before,
    );
    m.addLayer(
      {
        id: "pp-head",
        type: "line",
        source: SRC.head,
        layout: lineLayout,
        paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 1, 2.4, 6, 3.8] },
      },
      before,
    );
    // 立ち寄り先：通った所は色の点（白い縁）、これからの所は白い点
    m.addLayer({
      id: "pp-stop-future",
      type: "circle",
      source: SRC.stops,
      filter: ["==", ["get", "i"], -99],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 1.8, 6, 3.4],
        "circle-color": "#fffdf7",
        "circle-stroke-color": ["get", "color"],
        "circle-stroke-width": 1.2,
        "circle-opacity": 0.85,
        "circle-stroke-opacity": 0.7,
      },
    });
    m.addLayer({
      id: "pp-stop-past",
      type: "circle",
      source: SRC.stops,
      filter: ["==", ["get", "i"], -99],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, ["case", ["get", "major"], 3.2, 2.2], 6, ["case", ["get", "major"], 5.2, 4]],
        "circle-color": ["get", "color"],
        "circle-stroke-color": "#fffdf7",
        "circle-stroke-width": 1.4,
      },
    });
    m.addLayer({
      id: "pp-stop-label",
      type: "symbol",
      source: SRC.stops,
      filter: ["==", ["get", "i"], -99],
      layout: {
        // 英語表記モードでは label_en（src/lang.ts）
        "text-field": ["get", isEn() ? "label_en" : "label"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 2, ["case", ["get", "major"], 11, 10], 6, ["case", ["get", "major"], 13, 12]],
        "text-variable-anchor": ["left", "right", "top", "bottom"],
        "text-radial-offset": 0.7,
        "text-justify": "auto",
        "text-optional": true,
        "symbol-sort-key": ["case", ["get", "major"], 0, 1],
        "text-padding": 3,
      },
      paint: { "text-color": ["get", "dark"], "text-halo-color": "rgba(255,253,247,.95)", "text-halo-width": 1.6 },
    });
    this.layersReady = true;
    const font = this.labelFont();
    if (font) m.setLayoutProperty("pp-stop-label", "text-font", font);
    onLang(() => {
      if (m.getLayer("pp-stop-label")) m.setLayoutProperty("pp-stop-label", "text-field", ["get", isEn() ? "label_en" : "label"]);
    });
  }

  /** 都市名のラベルと同じ字体を使う（地図の字体の設定に合わせる） */
  private labelFont(): string[] | null {
    const f = this.ml.getLayer("cities-label") ? this.ml.getLayoutProperty("cities-label", "text-font") : null;
    return Array.isArray(f) ? (f as string[]) : null;
  }

  private setLegData() {
    const p = this.person!;
    const features: Feature<LineString | MultiLineString>[] = [];
    p.legs.forEach((leg, i) => {
      if (i === 0 || leg.length < 2) return;
      const parts = splitAntimeridian(leg);
      if (!parts.length) return;
      features.push({
        type: "Feature",
        properties: { i, color: roleColor(p.stops[i].role) },
        geometry: parts.length === 1 ? { type: "LineString", coordinates: parts[0] } : { type: "MultiLineString", coordinates: parts },
      });
    });
    const stops: Feature<Point>[] = p.stops.map((s, i) => ({
      type: "Feature",
      properties: {
        i,
        color: roleColor(s.role),
        dark: darken(roleColor(s.role)),
        major: !!s.major || i === 0 || i === p.stops.length - 1,
        label: s.place,
        label_en: s.place_en ?? s.place,
      },
      geometry: { type: "Point", coordinates: [wrapLon(s.at[0]), s.at[1]] },
    }));
    (this.ml.getSource(SRC.legs) as GeoJSONSource).setData({ type: "FeatureCollection", features });
    (this.ml.getSource(SRC.stops) as GeoJSONSource).setData({ type: "FeatureCollection", features: stops });
    (this.ml.getSource(SRC.head) as GeoJSONSource).setData(EMPTY);
  }

  /** その年にいる立ち寄り先（生まれる前は -1） */
  private stopAt(year: number): number {
    const st = this.person!.stops;
    if (this.pin != null && st[this.pin] && st[this.pin].y0 <= year && year <= Math.max(st[this.pin].y1, nextStart(st, this.pin) - 1)) return this.pin;
    this.pin = null;
    let lo = 0;
    let hi = st.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (st[mid].y0 <= year) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  /** 年が変わったとき（main.ts の updateUi から）。立ち寄り先が変わったときだけ地図を描き直す */
  sync(year: number) {
    if (!this.person || !this.layersReady) return;
    this.year = year;
    const prev = this.cur;
    const cur = this.stopAt(year);
    if (cur !== prev) this.applyStop(cur, prev);
    this.renderBar();
    document.body.classList.add("person-mode");
  }

  private applyStop(cur: number, prev: number) {
    const m = this.ml;
    this.cur = cur;
    cancelAnimationFrame(this.anim);
    // 1つ先へ進んだときは、その区間の線を少しずつ伸ばす（再生中・» で進めたとき）
    const animate = cur === prev + 1 && cur > 0 && !reduceMotion() && this.person!.legs[cur]?.length > 1;
    const shown = animate ? cur - 1 : cur;
    m.setFilter("pp-future", [">", ["get", "i"], shown]);
    for (const id of ["pp-glow", "pp-casing", "pp-past"]) m.setFilter(id, ["<=", ["get", "i"], shown]);
    m.setFilter("pp-stop-past", ["<=", ["get", "i"], shown]);
    m.setFilter("pp-stop-future", [">", ["get", "i"], shown]);
    // 地名は、通った所のうち大事な所と、今いる所の近く（直前の数か所）
    m.setFilter("pp-stop-label", ["all", ["<=", ["get", "i"], cur], ["any", ["get", "major"], [">=", ["get", "i"], cur - 2]]]);
    (m.getSource(SRC.head) as GeoJSONSource).setData(EMPTY);
    if (animate) this.animateLeg(cur);
    else this.placeMarker(cur, null);
  }

  /** 区間 i の線を伸ばしながら、光る点を動かす */
  private animateLeg(i: number) {
    const p = this.person!;
    const leg = p.legs[i];
    const color = roleColor(p.stops[i].role);
    const len = lineLen(leg);
    const dur = Math.min(2200, 500 + Math.sqrt(len) * 170);
    const t0 = performance.now();
    const src = this.ml.getSource(SRC.head) as GeoJSONSource;
    const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / dur);
      const part = lineCut(leg, ease(t));
      const parts = splitAntimeridian(part);
      src.setData({
        type: "FeatureCollection",
        features: parts.length
          ? [{ type: "Feature", properties: { color }, geometry: { type: "MultiLineString", coordinates: parts } }]
          : [],
      });
      const tip = part[part.length - 1];
      this.placeMarker(i, [wrapLon(tip[0]), tip[1]], t < 1);
      if (t < 1) this.anim = requestAnimationFrame(step);
      else {
        // 伸ばし終えたら、ふつうの「通った道」に入れる
        const m = this.ml;
        for (const id of ["pp-glow", "pp-casing", "pp-past", "pp-stop-past"]) m.setFilter(id, ["<=", ["get", "i"], i]);
        m.setFilter("pp-future", [">", ["get", "i"], i]);
        m.setFilter("pp-stop-future", [">", ["get", "i"], i]);
        src.setData(EMPTY);
        this.placeMarker(i, null);
      }
    };
    this.anim = requestAnimationFrame(step);
  }

  /** 今いる所の光る印（at を渡すと、移動中の位置に置く） */
  private placeMarker(i: number, at: [number, number] | null, moving = false) {
    const p = this.person!;
    if (i < 0) {
      this.marker?.remove();
      this.marker = null;
      return;
    }
    const s = p.stops[i];
    const pos: [number, number] = at ?? [wrapLon(s.at[0]), s.at[1]];
    if (!this.marker) {
      const el = document.createElement("div");
      el.className = "person-marker";
      el.innerHTML = `<span class="pm-glow"></span><span class="pm-ring"></span><span class="pm-core"></span><span class="pm-tag"></span>`;
      this.markerEl = el;
      this.marker = new maplibregl.Marker({ element: el }).setLngLat(pos).addTo(this.ml);
    } else this.marker.setLngLat(pos);
    const el = this.markerEl!;
    const dead = this.year > p.died;
    el.style.setProperty("--rc", roleColor(s.role));
    el.classList.toggle("moving", moving);
    el.classList.toggle("dead", dead);
    el.querySelector(".pm-tag")!.innerHTML = moving ? "" : `<b>${this.year}</b>${esc(isEn() ? (s.place_en ?? s.place) : s.place)}`;
  }

  // ---- 地図の寄せ方 ----
  /** 道筋全体が見えるように */
  fitAll() {
    const p = this.person;
    if (!p) return;
    const i = Math.max(0, this.stopAt(this.year || p.stops[0].y0));
    this.fitCoords([...p.legs.flat(), ...p.stops.map((s) => s.at)], 5, 1100, 0, p.stops[i]?.at);
  }

  /** 区間 i（前の立ち寄り先から i まで）が見えるように。近すぎるときは拡大しすぎない */
  private fitLeg(i: number) {
    const p = this.person!;
    const pts = [...(p.legs[i] ?? []), p.stops[i].at];
    if (i > 0) pts.push(p.stops[i - 1].at);
    this.fitCoords(pts, 4.6, 1300, 3, p.stops[i].at);
  }

  /**
   * 点の集まりが見えるように寄せる。地球の上の向き（3 次元の平均）で中心を決めるので、日付変更線をまたいでも崩れない。
   * 中心から 55 度より離れた点がある（世界一周など）ときは地球儀全体を見せ、中心は focus（今いる所）に寄せる。
   */
  private fitCoords(pts: [number, number][], maxZoom: number, duration: number, minSpan = 0, focus?: [number, number]) {
    if (!pts.length) return;
    const m = this.ml;
    const rad = Math.PI / 180;
    let X = 0;
    let Y = 0;
    let Z = 0;
    const vec = ([lon, lat]: [number, number]) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
    for (const q of pts) {
      const [x, y, z] = vec(q);
      X += x;
      Y += y;
      Z += z;
    }
    const len = Math.hypot(X, Y, Z);
    let c: [number, number] = len / pts.length < 0.2 ? (focus ?? pts[pts.length - 1]) : [Math.atan2(Y, X) / rad, Math.asin(Z / len) / rad];
    const cv = vec(c);
    let far = 0;
    for (const q of pts) {
      const v = vec(q);
      far = Math.max(far, Math.acos(Math.max(-1, Math.min(1, v[0] * cv[0] + v[1] * cv[1] + v[2] * cv[2]))) / rad);
    }
    const avoid = this.d.avoid();
    const dur = reduceMotion() ? 0 : duration;
    if (far > 55) {
      if (focus) c = focus;
      const lat = Math.max(-35, Math.min(45, c[1]));
      m.flyTo({ center: [wrapLon(c[0]), lat], zoom: this.d.map.worldZoom(lat), offset: [avoid.left / 2, -avoid.bottom / 2], duration: dur, essential: true, curve: 1.3 });
      return;
    }
    // 中心の経度からの差（±180 に収める）で範囲を求める
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let n = -Infinity;
    for (const [lon, lat] of pts) {
      const dx = wrapLon(lon - c[0]);
      w = Math.min(w, dx);
      e = Math.max(e, dx);
      s = Math.min(s, lat);
      n = Math.max(n, lat);
    }
    // 狭すぎる範囲は広げる（隣町への移動で地図が拡大しすぎないように）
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
    const padding = { top: 80, right: 50, bottom: 50 + avoid.bottom, left: 50 + avoid.left };
    const cam = m.cameraForBounds(
      [
        [w, Math.max(-85, s)],
        [e, Math.min(85, n)],
      ],
      { padding, maxZoom },
    );
    if (!cam) return;
    const zoom = Math.max(m.getMinZoom(), cam.zoom ?? m.getZoom());
    const cc = cam.center as { lng: number; lat: number } | undefined;
    const lat = cc ? cc.lat : (s + n) / 2;
    const lonOff = cc ? cc.lng : (w + e) / 2;
    m.flyTo({ center: [wrapLon(c[0] + lonOff), lat], zoom, duration: dur, essential: true, curve: 1.3 });
  }

  // ---- 再生（立ち寄り先を1つずつたどる） ----
  togglePlay() {
    if (this.playing) this.stopPlay();
    else this.play();
  }

  play() {
    const p = this.person;
    if (!p) return;
    this.playing = true;
    // 最後まで来ていたら、最初から
    if (this.cur >= p.stops.length - 1 || this.year > p.died) this.goStop(0, true);
    this.renderBar();
    this.d.changed();
    this.scheduleNext(this.cur <= 0 ? 900 : 300);
  }

  stopPlay() {
    if (!this.playing && !this.playTimer) return;
    this.playing = false;
    clearTimeout(this.playTimer);
    this.playTimer = 0;
    this.renderBar();
    this.refreshPlayButtons();
  }

  private scheduleNext(ms: number) {
    clearTimeout(this.playTimer);
    this.playTimer = window.setTimeout(() => {
      const p = this.person;
      if (!p || !this.playing) return;
      const next = this.cur + 1;
      if (next >= p.stops.length) {
        this.stopPlay();
        this.d.changed();
        return;
      }
      this.goStop(next, true);
      // 線を伸ばす時間＋文を読む時間
      const s = p.stops[next];
      const len = lineLen(p.legs[next] ?? []);
      const draw = Math.min(2200, 500 + Math.sqrt(len) * 170);
      const read = Math.min(3400, 1300 + (s.text?.length ?? 0) * 22);
      this.scheduleNext(draw + read);
    }, ms);
  }

  /** 立ち寄り先 i へ（その年へ移し、地図を寄せる） */
  goStop(i: number, follow: boolean) {
    const p = this.person;
    if (!p || !p.stops[i]) return;
    const y = p.stops[i].y0;
    this.pin = i;
    if (follow) this.fitLeg(i);
    if (y !== this.year) this.d.setYear(y);
    else {
      // 同じ年の中で次の立ち寄り先へ：年は変わらないので、ここで描き直す
      this.sync(y);
      this.d.changed();
    }
  }

  private onControl(e: Event) {
    const b = (e.target as Element).closest<HTMLElement>("[data-pp]");
    if (!b) return;
    e.preventDefault();
    const act = b.dataset.pp;
    if (act === "play") this.togglePlay();
    else if (act === "prev" || act === "next") this.stepStop(act === "prev" ? -1 : 1);
    else if (act === "close") this.d.exit();
    else if (act === "name") this.d.showCard();
    else if (act === "fit") this.fitAll();
    else if (act === "stop") {
      this.stopPlay();
      this.goStop(Number(b.dataset.i), true);
    }
  }

  stepStop(d: -1 | 1) {
    const p = this.person;
    if (!p) return;
    this.stopPlay();
    const base = this.year > p.died ? p.stops.length : this.cur;
    const i = Math.max(0, Math.min(p.stops.length - 1, base + d));
    this.goStop(i, true);
  }

  /** 大事な立ち寄り先（major・最初・最後）だけをたどる（⌘←→） */
  stepMajor(d: -1 | 1) {
    const p = this.person;
    if (!p) return;
    this.stopPlay();
    const base = this.year > p.died ? p.stops.length : this.year < p.born ? -1 : this.cur;
    const last = p.stops.length - 1;
    for (let i = base + d; i >= 0 && i <= last; i += d) {
      if (p.stops[i].major || i === 0 || i === last) {
        this.goStop(i, true);
        return;
      }
    }
  }

  /** カードの中の操作（再生・立ち寄り先の一覧）も同じ処理で受ける */
  handleCardClick(e: Event): boolean {
    const b = (e.target as Element).closest<HTMLElement>("[data-pp]");
    if (!b || !b.closest(".polity-card.person")) return false;
    this.onControl(e);
    return true;
  }

  // ---- 画面上部のバー（国を選んでいる間も、人物の再生と戻り道を残す） ----
  private roleAt(year: number): Role | null {
    const p = this.person!;
    let r: Role | null = p.roles[0] ?? null;
    for (const x of p.roles) if (x.from <= year) r = x;
    return r;
  }

  private nowInfo() {
    const p = this.person!;
    const y = this.year;
    const s = this.cur >= 0 ? p.stops[this.cur] : null;
    const before = y < p.born;
    const after = y > p.died;
    const role = s?.role ?? this.roleAt(y)?.role ?? "youth";
    // 表示名：立ち寄り先の label → その時期の役割の名前（立ち寄り先の役割が違えば、それを添える）
    const r = this.roleAt(y);
    const label = s?.label ?? (r && s && s.role !== r.role ? `${r.label}（${ROLE_STYLE[s.role]?.name ?? s.role}）` : (r?.label ?? ""));
    return { p, y, s, before, after, role, label, color: roleColor(role), age: y - p.born };
  }

  private renderBar() {
    if (!this.person) return;
    const { p, y, before, after, label, color, age } = this.nowInfo();
    const status = before ? `${p.born}年生まれ` : after ? `${p.died}年没` : `${age}歳ごろ・${esc(label)}`;
    const span = Math.max(1, p.died - p.born);
    const pct = Math.max(0, Math.min(100, ((y - p.born) / span) * 100));
    this.bar.hidden = false;
    this.bar.style.setProperty("--rc", color);
    this.bar.innerHTML = `
      <button type="button" class="pb-name" data-pp="name" title="${esc(p.name)}のカードを開く"><i class="pb-dot"></i><b>${esc(p.name)}</b><span class="pb-status">${status}</span></button>
      <span class="pb-ctrl">
        <button type="button" data-pp="prev" aria-label="前の立ち寄り先へ" title="前の立ち寄り先へ">‹</button>
        <button type="button" data-pp="play" class="pb-play${this.playing ? " on" : ""}" aria-label="${this.playing ? "止める" : "一生をたどる（再生）"}" title="${this.playing ? "止める" : "一生をたどる"}">${this.playing ? "❚❚" : "▶"}</button>
        <button type="button" data-pp="next" aria-label="次の立ち寄り先へ" title="次の立ち寄り先へ">›</button>
        <button type="button" data-pp="fit" aria-label="道筋の全体を見る" title="道筋の全体を見る">⤢</button>
        <button type="button" data-pp="close" class="pb-close" aria-label="人物の一生を閉じる" title="閉じる（Esc）">×</button>
      </span>
      <span class="pb-life" style="--p:${pct.toFixed(1)}%" aria-hidden="true">${this.lifeGradient()}</span>`;
  }

  /** 一生の帯：役割の色を年の順に並べた背景 */
  private lifeGradient(): string {
    const p = this.person!;
    const span = Math.max(1, p.died - p.born);
    const stops: string[] = [];
    p.roles.forEach((r, k) => {
      const a = ((Math.max(p.born, r.from) - p.born) / span) * 100;
      const b = (((p.roles[k + 1]?.from ?? p.died) - p.born) / span) * 100;
      stops.push(`${roleColor(r.role)} ${a.toFixed(1)}% ${b.toFixed(1)}%`);
    });
    return `<i class="pl-bar" style="background:linear-gradient(90deg, ${stops.join(", ")})"></i><i class="pl-now"></i>`;
  }

  private refreshPlayButtons() {
    for (const b of document.querySelectorAll<HTMLElement>('.polity-card.person [data-pp="play"]')) {
      b.classList.toggle("on", this.playing);
      b.innerHTML = this.playing ? "❚❚ 止める" : "▶ 一生をたどる";
    }
  }

  // ---- 人物のカード（国のカードと同じ、地図の左下に浮かぶカード） ----
  renderCard() {
    if (!this.person) return;
    const { p, y, s, before, after, label, color, age } = this.nowInfo();
    const life = `${p.born}–${p.died}`;
    const head = `<span class="swatch big person-swatch" aria-hidden="true"></span>
      <div><h2>${esc(p.name)}</h2>
      <div class="meta">${esc(life)} ・ ${esc(this.index.get(p.id)?.role ?? "")}</div></div>
      ${imageSlot(wikiRefs(p.source), "emblem", p.name)}`;
    const nowLine = before
      ? `<span class="muted">${y}年：まだ生まれていない（${p.born}年生まれ）</span>`
      : after
        ? `<span class="muted">${y}年：すでに死去（${p.died}年）</span>`
        : `<span class="pp-role" style="--c:${color}">${esc(label)}</span>${s ? `<b>${esc(s.place)}</b>` : ""}`;
    const peek = `<div class="pk-line">${nowLine}</div>${s && !before && !after && s.text ? `<div class="pk-line pk-period">${esc(s.text)}</div>` : ""}`;
    let body = "";
    if (p.summary) body += `<p class="pp-summary">${escY(p.summary)}</p>`;
    body += `<div class="pp-now" style="--c:${color}">
        <div class="pp-now-head"><span class="pp-year">${y}年</span>${before || after ? "" : `<span class="pp-age">${age}歳ごろ</span>`}${nowLine}</div>
        ${s && !before && !after ? `<p class="pp-text">${s.y0 !== y ? `<span class="pp-since">${s.y0}年から</span>` : ""}${escY(s.text ?? "")}</p>` : ""}
        ${s?.event && !before && !after ? `<p class="pp-ev"><a href="#" class="ylink" data-year="${s.y0}">${s.y0}</a> ${esc(s.event)}</p>` : ""}
      </div>`;
    body += `<div class="pp-actions">
        <button type="button" data-pp="prev" aria-label="前の立ち寄り先へ">‹</button>
        <button type="button" data-pp="play" class="pp-play${this.playing ? " on" : ""}">${this.playing ? "❚❚ 止める" : "▶ 一生をたどる"}</button>
        <button type="button" data-pp="next" aria-label="次の立ち寄り先へ">›</button>
      </div>`;
    // 役割の色の見本（この人物に出てくるものだけ）
    const kinds = [...new Set([...p.roles.map((r) => r.role), ...p.stops.map((x) => x.role)])];
    body += `<div class="pp-key">${kinds.map((k) => `<span><i style="--c:${roleColor(k)}"></i>${esc(ROLE_STYLE[k]?.name ?? k)}</span>`).join("")}</div>`;
    // 君主として（国のカードへ）
    const pols = [...new Set(Object.entries(this.d.idx.atlas.personRulers ?? {}).filter(([, v]) => v === p.id).map(([k]) => k.split("|")[0]))];
    if (pols.length) {
      body += `<p class="pp-pols"><span class="years">君主として</span>${pols
        .map((id) => {
          const q = this.d.idx.polityById.get(id);
          return q ? `<a href="#" class="plink" data-polity="${esc(id)}"><span class="swatch" style="background:${esc(q.color ?? "#ccc")}"></span>${esc(this.d.idx.shortName(q, y))}</a>` : "";
        })
        .join(" ")}</p>`;
    }
    // 率いた戦役（「戦役の再生」へ）
    const cmps = (this.d.idx.atlas.campaigns ?? []).filter((c) => c.leaders.includes(p.id));
    if (cmps.length) {
      body += `<p class="pp-pols pp-cmps"><span class="years">率いた戦役</span>${cmps
        .map((c) => `<a href="#" class="cmp-link" data-campaign="${esc(c.id)}" title="地図で再生する">${esc(c.name)}</a>`)
        .join("")}</p>`;
    }
    body += `<h3>道のり</h3><ol class="pp-stops">${p.stops
      .map((x, i) => {
        const cls = i === this.cur && !after ? "now" : i < this.cur || after ? "past" : "future";
        const yrs = x.y1 !== x.y0 ? `${x.y0}–${x.y1}` : String(x.y0);
        return `<li class="${cls}${x.major ? " major" : ""}" style="--c:${roleColor(x.role)}"><a href="#" data-pp="stop" data-i="${i}"><span class="ps-year">${yrs}</span><span class="ps-place">${esc(x.place)}</span></a>${
          x.text && (cls === "now" || x.major) ? `<span class="ps-text">${esc(x.text)}</span>` : ""
        }</li>`;
      })
      .join("")}</ol>`;
    this.d.panel.renderCustom(`person:${p.id}`, head, peek, body, "person", { "--rc": color });
    // 今の立ち寄り先が一覧の中で見えるように（立ち寄り先が変わったときだけ）
    const sk = `${p.id}:${this.cur}`;
    if (sk === this.scrolledKey) return;
    this.scrolledKey = sk;
    requestAnimationFrame(() => {
      const li = document.querySelector<HTMLElement>(".polity-card.person .pp-stops li.now");
      const sc = li?.closest<HTMLElement>(".card-body");
      if (li && sc) {
        const r = li.getBoundingClientRect();
        const rs = sc.getBoundingClientRect();
        if (r.top < rs.top + 40 || r.bottom > rs.bottom - 10) sc.scrollTop = Math.max(0, sc.scrollTop + (r.top - rs.top) - rs.height * 0.45);
      }
    });
  }
}

function nextStart(st: Stop[], i: number): number {
  return st[i + 1]?.y0 ?? Infinity;
}

/** 文字色：役割の色を暗くする（地図の上の地名を読みやすく） */
function darken(hex: string): string {
  const m = hex.match(/^#(..)(..)(..)$/);
  if (!m) return "#333";
  const f = (h: string) => Math.round(parseInt(h, 16) * 0.55).toString(16).padStart(2, "0");
  return `#${f(m[1])}${f(m[2])}${f(m[3])}`;
}
