// topojson-client の mesh() と同じ結果を、速く何度も求めるための道具。
// 年を動かすたびに国境線（所属の違うピースの間）を求め直すので、毎回すべてのピースの弧をたどり直すと重い
// （1万6千ピース・5万の弧）。そこで、弧ごとにどのピースが使っているか・弧の端点・座標を最初に一度だけ求めておき、
// 年ごとには「どの弧を描くか」の判定とつなぎ合わせ（stitch）だけをする。
// 結果（線の順番・座標）は topojson-client の mesh(topology, object, filter) とまったく同じになるようにしてある。

import type { Topology } from "topojson-specification";
import type { Feature, Geometry, MultiLineString } from "geojson";

type Pt = [number, number];

/** トポロジー全体の弧の情報（端点のキーと、座標に直した点の列）。同じトポロジーでは共有する */
class ArcTable {
  readonly start: string[];
  readonly end: string[];
  readonly empty: Uint8Array;
  private decoded: (Pt[] | undefined)[];
  constructor(private topo: Topology) {
    const n = topo.arcs.length;
    this.start = new Array(n);
    this.end = new Array(n);
    this.empty = new Uint8Array(n);
    this.decoded = new Array(n);
    const q = !!topo.transform;
    for (let j = 0; j < n; j++) {
      const arc = topo.arcs[j];
      const p0 = arc[0];
      let x = 0;
      let y = 0;
      if (q) for (const d of arc) (x += d[0]), (y += d[1]);
      else [x, y] = arc[arc.length - 1];
      this.start[j] = `${p0[0]},${p0[1]}`;
      this.end[j] = `${x},${y}`;
      if (arc.length < 3 && !arc[1][0] && !arc[1][1]) this.empty[j] = 1;
    }
  }
  /** 弧の点（経度・緯度）。topojson-client の transform と同じ計算 */
  points(j: number): Pt[] {
    let p = this.decoded[j];
    if (p) return p;
    const arc = this.topo.arcs[j];
    const t = this.topo.transform;
    p = new Array(arc.length);
    if (t) {
      const [kx, ky] = t.scale;
      const [dx, dy] = t.translate;
      let x0 = 0;
      let y0 = 0;
      for (let k = 0; k < arc.length; k++) {
        const a = arc[k];
        p[k] = [(x0 += a[0]) * kx + dx, (y0 += a[1]) * ky + dy];
      }
    } else for (let k = 0; k < arc.length; k++) p[k] = [arc[k][0], arc[k][1]];
    this.decoded[j] = p;
    return p;
  }
}
const tables = new WeakMap<Topology, ArcTable>();

/**
 * ピースの集まり（GeometryCollection の geometries。順番も mesh に渡すものと同じ）について、弧ごとに
 * 最初と最後に使うピースを覚えておく。filter(a, b) にはピースの番号（作るときに渡した番号）を渡す
 * （topojson の mesh の filter と同じく、1つのピースだけが使う弧は a === b）
 */
export class FastMesh {
  private table: ArcTable;
  /** 使われている弧（番号の小さい順）と、その最初の符号つき弧番号・最初と最後のピース */
  private arcIds: Int32Array;
  private signed: Int32Array;
  private first: Int32Array;
  private last: Int32Array;

  constructor(
    private topo: Topology,
    geoms: { type: string; arcs?: unknown }[],
    ids: ArrayLike<number>,
  ) {
    let t = tables.get(topo);
    if (!t) tables.set(topo, (t = new ArcTable(topo)));
    this.table = t;
    const n = topo.arcs.length;
    const signed = new Int32Array(n);
    const first = new Int32Array(n).fill(-1);
    const last = new Int32Array(n).fill(-1);
    let g = 0;
    const visit = (i: number) => {
      const j = i < 0 ? ~i : i;
      if (first[j] < 0) {
        first[j] = g;
        signed[j] = i;
      }
      last[j] = g;
    };
    geoms.forEach((geom, k) => {
      g = ids[k];
      const a = geom.arcs as never;
      switch (geom.type) {
        case "LineString":
          (a as number[]).forEach(visit);
          break;
        case "MultiLineString":
        case "Polygon":
          (a as number[][]).forEach((r) => r.forEach(visit));
          break;
        case "MultiPolygon":
          (a as number[][][]).forEach((p) => p.forEach((r) => r.forEach(visit)));
          break;
      }
    });
    const used: number[] = [];
    for (let j = 0; j < n; j++) if (first[j] >= 0) used.push(j);
    this.arcIds = Int32Array.from(used);
    this.signed = Int32Array.from(used, (j) => signed[j]);
    this.first = Int32Array.from(used, (j) => first[j]);
    this.last = Int32Array.from(used, (j) => last[j]);
  }

  /**
   * mesh(topology, object, filter) と同じ MultiLineString。選ばれた弧が前と同じなら、前に返したものと同じオブジェクトを返す
   * （地図に渡すデータが変わっていないと分かるように）
   */
  mesh(filter: (a: number, b: number) => boolean): MultiLineString {
    const arcs: number[] = [];
    const { first, last, signed } = this;
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let k = 0; k < signed.length; k++)
      if (filter(first[k], last[k])) {
        arcs.push(signed[k]);
        h1 = Math.imul(h1 ^ k, 16777619);
        h2 = Math.imul(h2 ^ (k * 31 + arcs.length), 2246822519);
      }
    const key = `${arcs.length}|${h1 >>> 0}|${h2 >>> 0}`;
    let g = this.results.get(key);
    if (g) {
      // 最近使ったものを後ろへ（古いものから捨てる）
      this.results.delete(key);
      this.results.set(key, g);
      return g;
    }
    g = this.toGeometry(this.stitch(arcs));
    if (this.results.size >= 64) this.results.delete(this.results.keys().next().value!);
    this.results.set(key, g);
    return g;
  }
  private results = new Map<string, MultiLineString>();

  /** 弧ごとの情報（ArcLines 用）：使われている弧の番号と、最初・最後のピース */
  get arcList(): { ids: Int32Array; first: Int32Array; last: Int32Array } {
    return { ids: this.arcIds, first: this.first, last: this.last };
  }
  /** 弧の点の列 */
  arcPoints(j: number): Pt[] {
    return this.table.points(j);
  }

  /** topojson-client の stitch と同じ手順（端点のキーを前もって求めてあるだけ） */
  private stitch(arcs: number[]): number[][] {
    const { start: S, end: E, empty } = this.table;
    const stitched = new Set<number>();
    type Frag = number[] & { start?: string; end?: string };
    const byStart = new Map<string, Frag>();
    const byEnd = new Map<string, Frag>();
    const fragments: number[][] = [];
    let emptyIndex = -1;
    arcs.forEach((i, j) => {
      if (empty[i < 0 ? ~i : i]) {
        const t = arcs[++emptyIndex];
        arcs[emptyIndex] = i;
        arcs[j] = t;
      }
    });
    for (const i of arcs) {
      const a = i < 0 ? ~i : i;
      const start = i < 0 ? E[a] : S[a];
      const end = i < 0 ? S[a] : E[a];
      let f: Frag | undefined;
      let g: Frag | undefined;
      if ((f = byEnd.get(start))) {
        byEnd.delete(f.end!);
        f.push(i);
        f.end = end;
        if ((g = byStart.get(end))) {
          byStart.delete(g.start!);
          const fg: Frag = g === f ? f : f.concat(g);
          fg.start = f.start;
          fg.end = g.end;
          byStart.set(fg.start!, fg);
          byEnd.set(fg.end!, fg);
        } else {
          byStart.set(f.start!, f);
          byEnd.set(f.end!, f);
        }
      } else if ((f = byStart.get(end))) {
        byStart.delete(f.start!);
        f.unshift(i);
        f.start = start;
        if ((g = byEnd.get(start))) {
          byEnd.delete(g.end!);
          const gf: Frag = g === f ? f : g.concat(f);
          gf.start = g.start;
          gf.end = f.end;
          byStart.set(gf.start!, gf);
          byEnd.set(gf.end!, gf);
        } else {
          byStart.set(f.start!, f);
          byEnd.set(f.end!, f);
        }
      } else {
        f = [i];
        f.start = start;
        f.end = end;
        byStart.set(start, f);
        byEnd.set(end, f);
      }
    }
    const flush = (a: Map<string, Frag>, b: Map<string, Frag>) => {
      for (const f of a.values()) {
        b.delete(f.start!);
        for (const i of f) stitched.add(i < 0 ? ~i : i);
        fragments.push([...f]);
      }
      a.clear();
    };
    flush(byEnd, byStart);
    flush(byStart, byEnd);
    for (const i of arcs) if (!stitched.has(i < 0 ? ~i : i)) fragments.push([i]);
    return fragments;
  }

  /** 弧の列を座標に（topojson-client の object() の line と同じ） */
  private toGeometry(lines: number[][]): MultiLineString {
    const T = this.table;
    return {
      type: "MultiLineString",
      coordinates: lines.map((arcs) => {
        const points: Pt[] = [];
        for (const i of arcs) {
          if (points.length) points.pop();
          const src = T.points(i < 0 ? ~i : i);
          if (i < 0) for (let k = src.length - 1; k >= 0; k--) points.push(src[k]);
          else for (let k = 0; k < src.length; k++) points.push(src[k]);
        }
        if (points.length < 2) points.push(points[0]);
        return points;
      }),
    };
  }
}

/**
 * 弧を1本ずつ別の地物（id = 弧の番号）として地図のソースに渡し、年ごとには描く弧の増減だけを送るための道具
 * （GeoJSONSource.updateData）。国境線のように、毎年ほとんど変わらない大きな線のデータを毎回送り直さないようにする。
 * 線は弧ごとに分かれるが、描かれる線分は mesh と同じ
 */
export class ArcLines {
  private on: Uint8Array;
  private geo: (Geometry | null | undefined)[];
  /** まだ1本も描いていない */
  private empty = true;
  constructor(
    topo: Topology,
    /** 弧の線（1本の MultiLineString）を描く形に直す（日付変更線の見かけの線を除くなど）。何も残らなければ null */
    private shape: (g: MultiLineString) => MultiLineString | null,
  ) {
    this.on = new Uint8Array(topo.arcs.length);
    this.geo = new Array(topo.arcs.length);
  }
  /**
   * filter に合う弧を描くようにするための差分（前に描いていた弧との違い）。前に何も描いていなければ initial = true
   * （そのときは差分でなく、add をソースのデータ全体として渡すほうが軽い）
   */
  diff(fm: FastMesh, filter: (a: number, b: number) => boolean): { add: Feature[]; remove: number[]; initial: boolean } | null {
    const initial = this.empty;
    const { ids, first, last } = fm.arcList;
    const next = new Uint8Array(this.on.length);
    for (let k = 0; k < ids.length; k++) if (filter(first[k], last[k])) next[ids[k]] = 1;
    const add: Feature[] = [];
    const remove: number[] = [];
    for (let j = 0; j < next.length; j++) {
      if (next[j] === this.on[j]) continue;
      let g = this.geo[j];
      if (g === undefined) g = this.geo[j] = this.shape({ type: "MultiLineString", coordinates: [fm.arcPoints(j)] });
      if (g) {
        if (next[j]) add.push({ type: "Feature", id: j, properties: {}, geometry: g });
        else remove.push(j);
      }
    }
    this.on = next;
    this.empty = initial && !add.length;
    return add.length || remove.length ? { add, remove, initial } : null;
  }
}
