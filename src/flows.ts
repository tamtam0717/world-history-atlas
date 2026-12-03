// 「世界をめぐる流れ」（data/flows、docs/flows-format.md）：物と人の流れを、地図の上を流れる光で描く。
//
// 見せ方（文字を読まなくても伝わるように）：
// - 線の太さ＝量（その年の量 × 航路の割合。量の平方根で太さを決め、小さな流れも見えるようにする）
// - 光の粒の速さ・明るさ・にじみ＝勢い（量が増えている時期は速く明るく、減っている時期はゆっくり暗く）
// - 両方向の交易（季節風・シルクロード）は粒が行き来する
//
// 描き方：線は MapLibre の line レイヤー（地球儀の裏側も正しく隠れる）。光の粒は地図の上に重ねた canvas に描く。
// 粒の位置は「航路の始点からの距離（km）」で持ち、毎フレーム、航路の頂点の画面位置（地図が動いたときだけ計算）から補間する。
// 粒の間隔は拡大率の 2 の累乗ごとに半分になる（拡大しても、それまでの粒はそのまま残り、間に新しい粒が入る）。
// 動かすのは表示中だけ（表示を消したとき・画面が隠れたときは requestAnimationFrame を止める）。毎秒 30 コマまで。

import type { GeoJSONSource, Map as MLMap, PointLike } from "maplibre-gl";
import type { Feature, FeatureCollection } from "geojson";
import { curveAt, curveMax, type Flow, type FlowRoute } from "./data";

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };
const FPS = 30;
const R_EARTH = 6371;

/** その年の流れの量（0〜1。範囲外は 0） */
export function flowVolume(f: Flow, year: number): number {
  return curveAt(f.volume, year);
}

/** その年の勢い（0〜1。0.5 が横ばい）。momentum の曲線がなければ、前後 8 年の量の変化の割合から求める */
export function flowMomentum(f: Flow, year: number): number {
  if (f.momentum?.length) return curveAt(f.momentum, year);
  const v = flowVolume(f, year);
  if (v <= 0) return 0;
  const first = f.volume[0][0];
  const last = f.volume[f.volume.length - 1][0];
  const a = year - 8 < first ? v * 0.6 : curveAt(f.volume, year - 8);
  const b = year + 8 > last ? v : curveAt(f.volume, year + 8);
  const rel = (b - a) / ((a + b) / 2 + 0.004);
  return Math.max(0.05, Math.min(1, 0.5 + 0.9 * rel));
}

/** 段階の言葉（カードの見出し用） */
export function flowPhase(f: Flow, year: number): string {
  const v = flowVolume(f, year);
  if (v <= 0) return year < f.volume[0][0] ? "まだ始まっていない" : "この年には描いていない";
  const max = curveMax(f.volume) || 1;
  const m = flowMomentum(f, year);
  if (year - f.volume[0][0] < 15 && m > 0.55) return "始まり";
  if (v >= 0.85 * max) return m < 0.4 ? "最盛期（かげりが見える）" : "最盛期";
  if (m >= 0.65) return "拡大";
  if (m <= 0.35) return "縮小";
  return "横ばい";
}

/** 航路のその年の割合 */
export function routeShare(r: FlowRoute, year: number): number {
  if (year < r.from || year > r.to) return 0;
  if (typeof r.share === "number") return r.share;
  // 曲線の範囲の外は端の値（航路の期間 from〜to の間は続いている）
  const c = r.share;
  if (!c.length) return 1;
  if (year <= c[0][0]) return c[0][1];
  if (year >= c[c.length - 1][0]) return c[c.length - 1][1];
  return curveAt(c, year);
}

/** 色を白と混ぜる（t=1 で白） */
function tint(hex: string, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => Math.round(x + (255 - x) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

interface RouteGeo {
  flow: Flow;
  fi: number;
  route: FlowRoute;
  /** 頂点の経度・緯度（経度は連続） */
  lon: Float64Array;
  lat: Float64Array;
  /** 単位ベクトル（地平線の判定用） */
  ux: Float64Array;
  uy: Float64Array;
  uz: Float64Array;
  /** 始点からの距離（km） */
  cum: Float64Array;
  /** MapLibre に渡す線（±180 で切ったもの） */
  lines: number[][][];
  /** 画面の位置（地図が動いたときに計算。見えない頂点は NaN） */
  sx: Float32Array;
  sy: Float32Array;
  /** 地平線に近いほど 0 に近づく透明度 */
  sa: Float32Array;
  /** 粒の位相（km） */
  phase: number;
}

interface Active {
  g: RouteGeo;
  /** 太さ（0〜1.5 くらい） */
  w: number;
  /** 勢い（0〜1） */
  mom: number;
  /** 強調（選んでいる流れ） */
  emph: boolean;
  /** 他を強調しているので淡く */
  dim: boolean;
}

export class FlowLayer {
  private routes: RouteGeo[] = [];
  private visible = false;
  private focus = new Set<string>();
  private year = 0;
  private active: Active[] = [];
  private sig = "";
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private lastFrame = 0;
  private projDirty = true;
  private sprites = new Map<string, HTMLCanvasElement>();
  private reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private loaded = false;
  /** 粒の見かけの大きさ・速さの基準（スマホは少し控えめ） */
  private small = matchMedia("(max-width: 799px)");
  /** 表示中の流れが変わったとき（凡例・ボタンの表示用） */
  onChange: () => void = () => {};

  constructor(
    private map: MLMap,
    readonly flows: Flow[],
  ) {
    flows.forEach((flow, fi) => {
      for (const route of flow.routes) this.routes.push(this.prepare(flow, fi, route));
    });
    this.canvas = document.createElement("canvas");
    this.canvas.className = "flow-canvas";
    this.ctx = this.canvas.getContext("2d")!;
    map.getContainer().appendChild(this.canvas);
    const dirty = () => {
      this.projDirty = true;
      // 止まっているとき（動きを減らす設定）は、地図が動いたら描き直す
      if (this.running() && !this.raf) this.kick();
    };
    map.on("move", dirty);
    map.on("resize", () => {
      this.resize();
      dirty();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
      else this.kick();
    });
    this.resize();
  }

  private prepare(flow: Flow, fi: number, route: FlowRoute): RouteGeo {
    const n = route.path.length / 2;
    const lon = new Float64Array(n);
    const lat = new Float64Array(n);
    const ux = new Float64Array(n);
    const uy = new Float64Array(n);
    const uz = new Float64Array(n);
    const cum = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      lon[i] = route.path[2 * i];
      lat[i] = route.path[2 * i + 1];
      const l = (lon[i] * Math.PI) / 180;
      const p = (lat[i] * Math.PI) / 180;
      ux[i] = Math.cos(p) * Math.cos(l);
      uy[i] = Math.cos(p) * Math.sin(l);
      uz[i] = Math.sin(p);
      if (i) {
        const d = ux[i] * ux[i - 1] + uy[i] * uy[i - 1] + uz[i] * uz[i - 1];
        cum[i] = cum[i - 1] + Math.acos(Math.max(-1, Math.min(1, d))) * R_EARTH;
      }
    }
    // ±180 をまたぐ所で線を切る（またぐ点は補間して両側に置く）
    const lines: number[][][] = [];
    let cur: number[][] = [];
    const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;
    for (let i = 0; i < n; i++) {
      if (i) {
        const a = lon[i - 1];
        const b = lon[i];
        const ka = Math.floor((a + 180) / 360);
        const kb = Math.floor((b + 180) / 360);
        if (ka !== kb) {
          const edge = (Math.max(ka, kb) * 360) - 180;
          const t = (edge - a) / (b - a);
          const y = lat[i - 1] + (lat[i] - lat[i - 1]) * t;
          const s = b > a ? 1 : -1;
          cur.push([180 * s, y]);
          lines.push(cur);
          cur = [[-180 * s, y]];
        }
      }
      cur.push([wrap(lon[i]), lat[i]]);
    }
    if (cur.length > 1) lines.push(cur);
    return {
      flow,
      fi,
      route,
      lon,
      lat,
      ux,
      uy,
      uz,
      cum,
      lines,
      sx: new Float32Array(n),
      sy: new Float32Array(n),
      sa: new Float32Array(n),
      phase: Math.random() * 1000,
    };
  }

  /** 地図のスタイルにレイヤーを足す（地図の load の後に呼ぶ。beforeId の下に入れる） */
  setup(beforeId: string) {
    const map = this.map;
    map.addSource("flows", { type: "geojson", data: EMPTY, tolerance: 0.6 });
    const vis = { visibility: "none" as const };
    // 光のにじみ（勢いが強いほど明るく広く）
    map.addLayer(
      {
        id: "flow-glow",
        type: "line",
        source: "flows",
        layout: { ...vis, "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-opacity": ["*", ["get", "o"], ["+", 0.1, ["*", 0.4, ["get", "m"]]]],
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, ["+", 3, ["*", 14, ["get", "w"]]], 6, ["+", 8, ["*", 34, ["get", "w"]]]],
          "line-blur": ["interpolate", ["linear"], ["zoom"], 1, ["+", 2, ["*", 8, ["get", "w"]]], 6, ["+", 6, ["*", 20, ["get", "w"]]]],
        },
      },
      beforeId,
    );
    // 線の芯（太さ＝量）。縁に白い細い線を重ね、どの国の色の上でも読めるようにする
    map.addLayer(
      {
        id: "flow-casing",
        type: "line",
        source: "flows",
        layout: { ...vis, "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#fffaf0",
          "line-opacity": ["*", ["get", "o"], 0.55],
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, ["+", 1.6, ["*", 5.5, ["get", "w"]]], 6, ["+", 3, ["*", 15, ["get", "w"]]]],
        },
      },
      beforeId,
    );
    map.addLayer(
      {
        id: "flow-core",
        type: "line",
        source: "flows",
        layout: { ...vis, "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-opacity": ["*", ["get", "o"], 0.9],
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, ["+", 0.6, ["*", 4.2, ["get", "w"]]], 6, ["+", 1.4, ["*", 12, ["get", "w"]]]],
        },
      },
      beforeId,
    );
    // 押しやすいように太い透明の線（クリック・ホバーの判定用）
    map.addLayer(
      {
        id: "flow-hit",
        type: "line",
        source: "flows",
        layout: { ...vis, "line-join": "round" },
        paint: { "line-color": "#000", "line-opacity": 0.01, "line-width": 18 },
      },
      beforeId,
    );
    this.loaded = true;
    this.apply();
  }

  /** 表示のオン・オフ（ショートカット・ボタン） */
  setVisible(on: boolean) {
    if (on === this.visible) return;
    this.visible = on;
    this.apply();
  }

  get isVisible() {
    return this.visible;
  }

  /** 強調する流れ（選んだ潮流に結びつく流れ・押した流れ）。表示がオフでも、これらは描く */
  setFocus(ids: string[]) {
    const k = [...ids].sort().join(",");
    if (k === [...this.focus].sort().join(",")) return;
    this.focus = new Set(ids);
    this.apply();
  }

  get focused(): string[] {
    return [...this.focus];
  }

  setYear(year: number) {
    if (year === this.year) return;
    this.year = year;
    this.apply();
  }

  /** その年に描く流れ（強調だけのときは強調する流れ） */
  shownFlows(): Flow[] {
    const seen = new Set<Flow>();
    for (const a of this.active) seen.add(a.g.flow);
    return [...seen];
  }

  /** その年に動いている流れ（表示のオン・オフに関係なく） */
  flowsAt(year: number): Flow[] {
    return this.flows.filter((f) => flowVolume(f, year) > 0 && f.routes.some((r) => routeShare(r, year) > 0));
  }

  /** 点（画面座標）にある流れの ID */
  hit(point: PointLike): string | null {
    if (!this.loaded || !this.active.length) return null;
    const f = this.map.queryRenderedFeatures(point, { layers: ["flow-hit"] });
    if (!f.length) return null;
    // 強調しているもの、太いものを優先
    f.sort((a, b) => (b.properties!.e as number) - (a.properties!.e as number) || (b.properties!.w as number) - (a.properties!.w as number));
    return f[0].properties!.fid as string;
  }

  /** ホバーの文字（流れの名前と航路） */
  hoverText(point: PointLike): string {
    if (!this.loaded || !this.active.length) return "";
    const f = this.map.queryRenderedFeatures(point, { layers: ["flow-hit"] })[0];
    if (!f) return "";
    const fl = this.flows.find((x) => x.id === f.properties!.fid);
    const r = fl?.routes.find((x) => x.id === f.properties!.rid);
    return fl ? `${fl.name}${r ? `\n${r.name}` : ""}\n（押すと説明）` : "";
  }

  private apply() {
    const y = this.year;
    const showAll = this.visible;
    const act: Active[] = [];
    if (y) {
      for (const g of this.routes) {
        const f = g.flow;
        const emph = this.focus.has(f.id);
        if (!showAll && !emph) continue;
        const sh = routeShare(g.route, y);
        const v = flowVolume(f, y);
        if (sh <= 0 || v <= 0) continue;
        const w = (f.weight ?? 1) * Math.sqrt(v * sh) * (g.route.secondary ? 0.55 : 1);
        act.push({ g, w, mom: flowMomentum(f, y), emph, dim: this.focus.size > 0 && !emph && showAll });
      }
    }
    this.active = act;
    if (!this.loaded) return;
    const on = act.length > 0;
    for (const l of ["flow-glow", "flow-casing", "flow-core", "flow-hit"]) this.map.setLayoutProperty(l, "visibility", on ? "visible" : "none");
    // 量・勢いを丸めて、変わったときだけ地図に送る
    const sig = act.map((a) => `${a.g.fi}.${a.g.route.id}:${Math.round(a.w * 50)}:${Math.round(a.mom * 20)}:${a.emph ? 1 : 0}${a.dim ? 1 : 0}`).join("|");
    if (sig !== this.sig) {
      this.sig = sig;
      const features: Feature[] = [];
      // 細いものから描いて、太いもの・強調するものを上に
      const order = [...act].sort((a, b) => Number(a.emph) - Number(b.emph) || a.w - b.w);
      for (const a of order) {
        const f = a.g.flow;
        const o = a.dim ? 0.28 : a.g.route.secondary ? 0.6 : 1;
        features.push({
          type: "Feature",
          properties: {
            fid: f.id,
            rid: a.g.route.id,
            color: f.color,
            w: Math.round((a.emph ? a.w * 1.25 : a.w) * 50) / 50,
            m: Math.round(a.mom * 20) / 20,
            o,
            e: a.emph ? 1 : 0,
          },
          geometry: { type: "MultiLineString", coordinates: a.g.lines },
        });
      }
      (this.map.getSource("flows") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
    }
    this.projDirty = true;
    if (on) this.kick();
    else {
      this.stop();
      this.clear();
    }
    this.onChange();
  }

  private running(): boolean {
    return this.active.length > 0 && !document.hidden;
  }

  private kick() {
    if (this.raf || !this.running()) return;
    this.lastFrame = 0;
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private clear() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private resize() {
    const c = this.map.getContainer();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(c.clientWidth * dpr);
    this.canvas.height = Math.round(c.clientHeight * dpr);
    this.canvas.style.width = `${c.clientWidth}px`;
    this.canvas.style.height = `${c.clientHeight}px`;
  }

  /** 地球儀の半径（ピクセル）。MapLibre の地球儀は 512·2^zoom / (2π cos 中心の緯度) */
  private globeRadius(): number {
    const lat = (this.map.getCenter().lat * Math.PI) / 180;
    return (512 * 2 ** this.map.getZoom()) / (2 * Math.PI * Math.max(0.05, Math.cos(lat)));
  }

  /** 頂点の画面位置を計算する（地図が動いたときだけ） */
  private project() {
    this.projDirty = false;
    const map = this.map;
    const R = this.globeRadius();
    // カメラは中心の地表から 1.5 × 画面の高さの距離。地平線は中心から角度 acos(R / (R + D)) の所
    const D = 1.5 * map.getContainer().clientHeight;
    const horizon = R / (R + D);
    const c = map.getCenter();
    const cl = (c.lng * Math.PI) / 180;
    const cp = (c.lat * Math.PI) / 180;
    const cx = Math.cos(cp) * Math.cos(cl);
    const cy = Math.cos(cp) * Math.sin(cl);
    const cz = Math.sin(cp);
    const fade = Math.max(0.02, (1 - horizon) * 0.25);
    for (const a of this.active) {
      const g = a.g;
      const n = g.lon.length;
      for (let i = 0; i < n; i++) {
        const d = g.ux[i] * cx + g.uy[i] * cy + g.uz[i] * cz;
        if (d <= horizon) {
          g.sx[i] = NaN;
          g.sa[i] = 0;
          continue;
        }
        const p = map.project([((((g.lon[i] + 180) % 360) + 360) % 360) - 180, g.lat[i]]);
        g.sx[i] = p.x;
        g.sy[i] = p.y;
        g.sa[i] = Math.min(1, (d - horizon) / fade);
      }
    }
  }

  /** 流れの色の光の粒（中心は白く、まわりに色のにじみ） */
  private sprite(color: string): HTMLCanvasElement {
    let s = this.sprites.get(color);
    if (s) return s;
    const N = 48;
    s = document.createElement("canvas");
    s.width = s.height = N;
    const g = s.getContext("2d")!;
    const grad = g.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N / 2);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.16, "rgba(255,253,245,0.95)");
    grad.addColorStop(0.34, tint(color, 0.35).replace("rgb", "rgba").replace(")", ",0.75)"));
    grad.addColorStop(0.62, tint(color, 0.1).replace("rgb", "rgba").replace(")", ",0.25)"));
    grad.addColorStop(1, tint(color, 0).replace("rgb", "rgba").replace(")", ",0)"));
    g.fillStyle = grad;
    g.fillRect(0, 0, N, N);
    this.sprites.set(color, s);
    return s;
  }

  private frame(t: number) {
    this.raf = 0;
    if (!this.running()) return;
    const still = this.reduceMotion.matches;
    // 毎秒 FPS コマまで（間引いたフレームは次を待つ）
    if (!still && this.lastFrame && t - this.lastFrame < 1000 / FPS - 2) {
      this.raf = requestAnimationFrame((tt) => this.frame(tt));
      return;
    }
    const dt = this.lastFrame ? Math.min(0.1, (t - this.lastFrame) / 1000) : 0;
    this.lastFrame = t;
    if (this.projDirty) this.project();
    this.draw(still ? 0 : dt);
    if (!still) this.raf = requestAnimationFrame((tt) => this.frame(tt));
  }

  private draw(dt: number) {
    const ctx = this.ctx;
    const dpr = this.canvas.width / Math.max(1, this.map.getContainer().clientWidth);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const R = this.globeRadius();
    const pxPerKm = R / R_EARTH;
    const z = this.map.getZoom();
    const small = this.small.matches;
    // 粒の大きさは拡大率で少し変える（引いたときは小さく）
    const zs = Math.max(0.55, Math.min(1.35, 0.55 + (z - 1) * 0.16));
    ctx.lineCap = "round";
    let budget = small ? 450 : 900; // 1 フレームの粒の上限
    for (const a of this.active) {
      const g = a.g;
      const n = g.lon.length;
      const L = g.cum[n - 1];
      if (L <= 0) continue;
      const sec = !!g.route.secondary;
      const vol = Math.min(1.4, a.w);
      // 速さ（画面のピクセル/秒）＝勢い。間隔（ピクセル）＝量が多いほど詰まる
      const speedPx = (small ? 0.8 : 1) * (14 + 64 * a.mom) * (sec ? 0.75 : 1);
      const spacingPx = Math.max(22, Math.min(150, 120 - 85 * vol)) * (sec ? 1.6 : 1) * (a.dim ? 1.8 : 1);
      // 間隔は km の 2 の累乗にそろえる（拡大しても粒が飛ばないように）
      const spKm = 2 ** Math.round(Math.log2(spacingPx / pxPerKm));
      g.phase = (g.phase + dt * (speedPx / pxPerKm)) % (spKm * 64);
      const trailKm = ((6 + 22 * a.mom) * zs) / pxPerKm;
      const headPx = (2.2 + 4.5 * Math.min(1, vol)) * zs * (0.75 + 0.5 * a.mom) * (a.emph ? 1.25 : 1) * (sec ? 0.7 : 1);
      const alpha = (a.dim ? 0.35 : 1) * (sec ? 0.7 : 1) * (0.55 + 0.45 * a.mom);
      const spr = this.sprite(g.flow.color);
      const trail = tint(g.flow.color, 0.55);
      ctx.strokeStyle = trail;
      ctx.lineWidth = Math.max(1, headPx * 0.55);
      const dirs = g.route.both ? [1, -1] : [1];
      // 見えている区間（両端の頂点が見えている連続した区間）ごとに、その中の粒を描く
      let i = 0;
      while (i < n - 1 && budget > 0) {
        while (i < n - 1 && (Number.isNaN(g.sx[i]) || Number.isNaN(g.sx[i + 1]))) i++;
        if (i >= n - 1) break;
        let j = i;
        while (j < n - 1 && !Number.isNaN(g.sx[j + 1])) j++;
        const s0 = g.cum[i];
        const s1 = g.cum[j];
        for (const dir of dirs) {
          // dir = -1 は逆向き（半間隔ずらす）
          const ph = dir > 0 ? g.phase : -g.phase + spKm / 2;
          const k0 = Math.ceil((s0 - ph) / spKm);
          const k1 = Math.floor((s1 - ph) / spKm);
          for (let k = k0; k <= k1 && budget > 0; k++) {
            const s = ph + k * spKm;
            const head = this.at(g, s, i, j);
            if (!head) continue;
            const tail = this.at(g, s - dir * trailKm, i, j);
            const mid = this.at(g, s - dir * trailKm * 0.5, i, j);
            const fadeA = head[2] * alpha;
            if (fadeA <= 0.02) continue;
            budget--;
            if (tail && mid) {
              ctx.globalAlpha = fadeA * 0.55;
              ctx.beginPath();
              ctx.moveTo(tail[0], tail[1]);
              ctx.lineTo(mid[0], mid[1]);
              ctx.lineTo(head[0], head[1]);
              ctx.stroke();
            }
            ctx.globalAlpha = fadeA;
            const sz = headPx * 2.6;
            ctx.drawImage(spr, head[0] - sz / 2, head[1] - sz / 2, sz, sz);
          }
        }
        i = j + 1;
      }
    }
    ctx.globalAlpha = 1;
  }

  /** 航路の距離 s（km）の画面位置と透明度。区間 [i, j] の外・見えない所は null */
  private at(g: RouteGeo, s: number, i: number, j: number): [number, number, number] | null {
    const cum = g.cum;
    if (s < cum[i] || s > cum[j]) return null;
    let lo = i;
    let hi = j;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (cum[m] <= s) lo = m;
      else hi = m;
    }
    const d = cum[hi] - cum[lo];
    const t = d > 0 ? (s - cum[lo]) / d : 0;
    const x0 = g.sx[lo];
    const x1 = g.sx[hi];
    if (Number.isNaN(x0) || Number.isNaN(x1)) return null;
    const y0 = g.sy[lo];
    const y1 = g.sy[hi];
    // 画面の上で大きく飛ぶ区間（地図の端の折り返し）は描かない
    if (Math.abs(x1 - x0) > 400 || Math.abs(y1 - y0) > 400) return null;
    return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, g.sa[lo] + (g.sa[hi] - g.sa[lo]) * t];
  }
}
