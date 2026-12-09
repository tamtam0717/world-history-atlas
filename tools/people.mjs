// 「人物の一生」（data/people/*.yaml。docs/data-format.md の「人物」）を検証し、
// 地図に描く道筋（経緯度の点列）を作る。build_data.mjs から呼ぶ。
//
// - 陸の移動（既定）は大円に沿って約 100 km ごとに点を足す。
// - 海の移動（by: sea）は、陸地を避ける経路を 0.1 度の格子の A* で求め、見通しのきく点だけを残す（糸を張るように）。
//   陸地の格子は public/data/pieces.topo.json から作り（.cache/landmask_0.1.bin に保存）、
//   求めた海路は data/generated/sea_routes.json に保存して commit する（次からは計算しない）。
// - 経度は前の点から 180 度以内になるように続ける（日付変更線をまたいでも途切れない）。画面側で ±180 度で分けて描く。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/** 役割（線の色）。src/people.ts の ROLE_STYLE と同じ並び */
export const ROLES = ["ruler", "conquest", "voyage", "travel", "trade", "faith", "study", "politics", "exile", "youth"];

const RES = 0.1; // 格子の大きさ（度）
const W = Math.round(360 / RES);
const H = Math.round(180 / RES);
const LAND_COST = 40; // 陸地の格子を通る重み（港の出入り・閉じて見える狭い海峡だけ通れるように、無限大にはしない）
const NEAR_COST = 1.25; // 陸地のすぐそばの海（線が海岸に重ならないよう、少し沖を通らせる）

const R_EARTH = 6371;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
function haversine(a, b) {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}
/** 大円に沿った点列（a, b を含む）。step km ごと */
export function greatCircle(a, b, step = 100) {
  const d = haversine(a, b);
  const n = Math.max(1, Math.ceil(d / step));
  if (n === 1) return [a, b];
  const [l1, p1, l2, p2] = [rad(a[0]), rad(a[1]), rad(b[0]), rad(b[1])];
  const v1 = [Math.cos(p1) * Math.cos(l1), Math.cos(p1) * Math.sin(l1), Math.sin(p1)];
  const v2 = [Math.cos(p2) * Math.cos(l2), Math.cos(p2) * Math.sin(l2), Math.sin(p2)];
  const om = Math.acos(Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2])));
  if (om < 1e-9) return [a, b];
  const out = [a];
  for (let k = 1; k < n; k++) {
    const t = k / n;
    const s1 = Math.sin((1 - t) * om) / Math.sin(om);
    const s2 = Math.sin(t * om) / Math.sin(om);
    const x = s1 * v1[0] + s2 * v2[0];
    const y = s1 * v1[1] + s2 * v2[1];
    const z = s1 * v1[2] + s2 * v2[2];
    out.push([deg(Math.atan2(y, x)), deg(Math.atan2(z, Math.hypot(x, y)))]);
  }
  out.push(b);
  return out;
}

// ---- 陸地の格子 ----
function buildLandMask(ROOT) {
  const topoFile = path.join(ROOT, "public", "data", "pieces.topo.json");
  const cacheFile = path.join(ROOT, ".cache", "landmask_0.1.bin");
  if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).mtimeMs >= fs.statSync(topoFile).mtimeMs) {
    return new Uint8Array(fs.readFileSync(cacheFile));
  }
  const t0 = Date.now();
  const topo = JSON.parse(fs.readFileSync(topoFile, "utf8"));
  const [sx, sy] = topo.transform.scale;
  const [tx, ty] = topo.transform.translate;
  const arcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map((p) => ((x += p[0]), (y += p[1]), [x * sx + tx, y * sy + ty]));
  });
  const ringOf = (ids) => {
    const pts = [];
    for (const id of ids) {
      const a = id < 0 ? arcs[~id].slice().reverse() : arcs[id];
      for (let k = pts.length ? 1 : 0; k < a.length; k++) pts.push(a[k]);
    }
    return pts;
  };
  const mask = new Uint8Array(W * H);
  const xs = [];
  for (const g of topo.objects.pieces.geometries) {
    const list = g.type === "Polygon" ? [g.arcs] : g.type === "MultiPolygon" ? g.arcs : [];
    for (const rings of list) {
      const rs = rings.map(ringOf);
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [, y] of rs[0]) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      // 行（緯度の中心）ごとに、偶奇の規則で内側を塗る
      const r0 = Math.max(0, Math.floor((90 - maxY) / RES));
      const r1 = Math.min(H - 1, Math.ceil((90 - minY) / RES));
      for (let r = r0; r <= r1; r++) {
        const lat = 90 - (r + 0.5) * RES;
        xs.length = 0;
        for (const ring of rs) {
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i];
            const [xj, yj] = ring[j];
            if (yi > lat !== yj > lat) xs.push(xi + ((lat - yi) * (xj - xi)) / (yj - yi));
          }
        }
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const c0 = Math.max(0, Math.ceil((xs[k] + 180) / RES - 0.5));
          const c1 = Math.min(W - 1, Math.floor((xs[k + 1] + 180) / RES - 0.5));
          for (let c = c0; c <= c1; c++) mask[r * W + c] = 1;
        }
      }
    }
  }
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, mask);
  console.log(`人物：陸地の格子を作りました（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
  return mask;
}

/** 陸地からの距離（格子の数。0 = 陸、1・2 = すぐそばの海、3 = それより沖） */
function nearLand(mask) {
  const near = new Uint8Array(W * H).fill(3);
  for (let r = 0; r < H; r++)
    for (let c = 0; c < W; c++) {
      if (!mask[r * W + c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= H) continue;
        for (let dc = -2; dc <= 2; dc++) {
          const cc = (c + dc + W) % W;
          const d = Math.max(Math.abs(dr), Math.abs(dc));
          const k = rr * W + cc;
          if (d < near[k]) near[k] = d;
        }
      }
    }
  return near;
}

const cellOf = (lon, lat) => {
  let c = Math.floor((((lon + 180) % 360) + 360) % 360 / RES);
  if (c >= W) c = W - 1;
  const r = Math.min(H - 1, Math.max(0, Math.floor((90 - lat) / RES)));
  return r * W + c;
};
const centerOf = (k) => [((k % W) + 0.5) * RES - 180, 90 - (Math.floor(k / W) + 0.5) * RES];

/** 最小ヒープ（格子の番号と優先度） */
class Heap {
  constructor() {
    this.k = [];
    this.p = [];
  }
  push(k, p) {
    const K = this.k;
    const P = this.p;
    let i = K.length;
    K.push(k);
    P.push(p);
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (P[j] <= p) break;
      K[i] = K[j];
      P[i] = P[j];
      i = j;
    }
    K[i] = k;
    P[i] = p;
  }
  pop() {
    const K = this.k;
    const P = this.p;
    const top = K[0];
    const lk = K.pop();
    const lp = P.pop();
    if (K.length) {
      let i = 0;
      const n = K.length;
      for (;;) {
        let m = 2 * i + 1;
        if (m >= n) break;
        if (m + 1 < n && P[m + 1] < P[m]) m++;
        if (P[m] >= lp) break;
        K[i] = K[m];
        P[i] = P[m];
        i = m;
      }
      K[i] = lk;
      P[i] = lp;
    }
    return top;
  }
  get size() {
    return this.k.length;
  }
}

export class SeaRouter {
  constructor(ROOT) {
    this.mask = buildLandMask(ROOT);
    this.near = nearLand(this.mask);
    this.g = new Float64Array(W * H).fill(Infinity);
    this.from = new Int32Array(W * H).fill(-1);
    this.touched = [];
  }
  cost(k) {
    if (this.mask[k]) return LAND_COST;
    return this.near[k] < 3 ? NEAR_COST : 1;
  }
  /** a → b の海路（経緯度の点列。a・b を含む） */
  route(a, b) {
    const { g, from } = this;
    for (const k of this.touched) {
      g[k] = Infinity;
      from[k] = -1;
      if (this.closed) this.closed[k] = 0;
    }
    this.touched = [];
    // 行ごとの東西の幅（km）・南北の幅、斜めの距離。三角関数は前もって計算しておく
    if (!this.dx) {
      this.dx = new Float64Array(H);
      this.sinLat = new Float64Array(H);
      this.cosLat = new Float64Array(H);
      for (let r = 0; r < H; r++) {
        const lat = rad(90 - (r + 0.5) * RES);
        this.dx[r] = rad(RES) * R_EARTH * Math.cos(lat);
        this.sinLat[r] = Math.sin(lat);
        this.cosLat[r] = Math.cos(lat);
      }
      this.cosLon = new Float64Array(W);
      this.sinLon = new Float64Array(W);
      for (let c = 0; c < W; c++) {
        const lon = rad((c + 0.5) * RES - 180);
        this.cosLon[c] = Math.cos(lon);
        this.sinLon[c] = Math.sin(lon);
      }
    }
    const { dx, sinLat, cosLat, cosLon, sinLon, mask, near } = this;
    const DY = rad(RES) * R_EARTH;
    const s = cellOf(a[0], a[1]);
    const t = cellOf(b[0], b[1]);
    const tr = Math.floor(t / W);
    const tc = t % W;
    const gx = cosLat[tr] * cosLon[tc];
    const gy = cosLat[tr] * sinLon[tc];
    const gz = sinLat[tr];
    const WEIGHT = 1.3; // 少しだけ近道を優先して速くする（最短から数 % ずれてよい）
    const h = (r, c) => {
      const d = cosLat[r] * cosLon[c] * gx + cosLat[r] * sinLon[c] * gy + sinLat[r] * gz;
      return WEIGHT * R_EARTH * Math.acos(d > 1 ? 1 : d < -1 ? -1 : d);
    };
    const costOf = (k) => (mask[k] ? LAND_COST : near[k] < 3 ? NEAR_COST : 1);
    const heap = new Heap();
    const closed = (this.closed ??= new Uint8Array(W * H));
    g[s] = 0;
    this.touched.push(s);
    heap.push(s, 0);
    let found = false;
    let n = 0;
    while (heap.size) {
      const pp = heap.p[0];
      const k = heap.pop();
      if (k === t) {
        found = true;
        break;
      }
      const r = Math.floor(k / W);
      const c = k % W;
      const gk = g[k];
      if (closed[k]) continue; // 一度広げた格子は開き直さない（重みつき A* の定石）
      closed[k] = 1;
      void pp;
      if (++n > 4e7) break;
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= H) continue;
        const ex = (dx[r] + dx[rr]) / 2;
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const cc = (c + dc + W) % W;
          const kk = rr * W + cc;
          const len = !dr ? ex : !dc ? DY : Math.sqrt(ex * ex + DY * DY);
          const ng = gk + len * costOf(kk);
          if (!closed[kk] && ng < g[kk]) {
            if (g[kk] === Infinity) this.touched.push(kk);
            g[kk] = ng;
            from[kk] = k;
            heap.push(kk, ng + h(rr, cc));
          }
        }
      }
    }
    if (!found) { if (process.env.PEOPLE_DEBUG) console.log("  A* 失敗", n, heap.size); return null; }
    const cells = [];
    for (let k = t; k !== -1; k = from[k]) cells.push(k);
    cells.reverse();
    return this.smooth(cells, a, b);
  }
  /** 格子の道を、見通しのきく点だけにする（線分が、もとの道にない陸地を通らない範囲で、いちばん遠い点へ） */
  smooth(cells, a, b) {
    const onPath = new Set(cells);
    // 経度を続ける（日付変更線をまたぐとき）
    const pts = [];
    let prev = null;
    for (const k of cells) {
      const p = centerOf(k);
      if (prev) while (p[0] - prev[0] > 180) p[0] -= 360;
      if (prev) while (p[0] - prev[0] < -180) p[0] += 360;
      pts.push(p);
      prev = p;
    }
    // もとの道のうち陸地の格子の数（累積）。陸を通る区間（港の出入り・内陸の目的地）は、もとの道より陸を長く通らない直線を許す
    const landPre = [0];
    for (const k of cells) landPre.push(landPre[landPre.length - 1] + (this.mask[k] ? 1 : 0));
    const clear = (i, j) => {
      const p = pts[i];
      const q = pts[j];
      const d = Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
      const n = Math.ceil(d / (RES / 3));
      const allowLand = (landPre[j + 1] - landPre[i]) * 3 + 1; // 標本は格子の 1/3 ごと
      let land = 0;
      for (let s = 1; s < n; s++) {
        const k = cellOf(p[0] + ((q[0] - p[0]) * s) / n, p[1] + ((q[1] - p[1]) * s) / n);
        if (this.mask[k] && !onPath.has(k) && ++land > allowLand) return false;
        // 海岸のすぐそば（もとの道が沖を通っている所）も避ける
        if (!this.mask[k] && this.near[k] < 2 && !onPath.has(k) && allowLand <= 1) return false;
      }
      return true;
    };
    const out = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      let j = pts.length - 1;
      // 遠い点から順に見通しを調べる（二分探索ではなく、長い道でも十分速い）
      while (j > i + 1 && !clear(i, j)) j = Math.max(i + 1, j - Math.max(1, Math.floor((j - i) / 8)));
      // 細かく詰める
      let jj = j;
      while (jj + 1 < pts.length && clear(i, jj + 1)) jj++;
      out.push(pts[jj]);
      i = jj;
    }
    // 端は格子の中心ではなく、もとの点にする
    out[0] = [a[0], a[1]];
    const last = [b[0], b[1]];
    while (last[0] - out[out.length - 2]?.[0] > 180) last[0] -= 360;
    while (last[0] - out[out.length - 2]?.[0] < -180) last[0] += 360;
    out[out.length - 1] = last;
    // 沖の長い直線は、経緯度の平面で 1 度ごとに点を足す（画面でも同じ線になるように）
    const dense = [out[0]];
    for (let k = 1; k < out.length; k++) {
      const p = out[k - 1];
      const q = out[k];
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1])) / 1));
      for (let s = 1; s <= n; s++) dense.push([p[0] + ((q[0] - p[0]) * s) / n, p[1] + ((q[1] - p[1]) * s) / n]);
    }
    return dense;
  }
}

const round2 = (p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];

/** 名前の比較用（中黒・＝・空白・括弧の中を除く） */
const normName = (s) =>
  String(s ?? "")
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/[\s・･＝=\-‐]/g, "");

/**
 * 海路の計算と保存（人物・戦役で共有する）。求めた海路は data/generated/sea_routes.json に保存して commit する。
 * save() は今回使った海路だけを残して書き出す（使われなくなった経路は消える）。build_data.mjs が最後に 1 回呼ぶ。
 */
export function seaRoutes(ROOT, DATA) {
  const routeFile = path.join(DATA, "generated", "sea_routes.json");
  const routes = fs.existsSync(routeFile) ? JSON.parse(fs.readFileSync(routeFile, "utf8")) : {};
  const used = {};
  let router = null;
  let computed = 0;
  const t0 = Date.now();
  return {
    get(a, b) {
      const key = crypto.createHash("sha1").update(JSON.stringify([round2(a), round2(b)])).digest("hex").slice(0, 16);
      if (!(key in routes)) {
        router ??= new SeaRouter(ROOT);
        const t1 = Date.now();
        const r = router.route(a, b);
        if (process.env.PEOPLE_DEBUG) console.log(`  海路 ${JSON.stringify(a)} → ${JSON.stringify(b)}: ${Date.now() - t1}ms ${r ? r.length + "点" : "なし"}`);
        routes[key] = r ? r.map(round2) : null;
        computed++;
        fs.writeFileSync(routeFile, JSON.stringify(routes)); // 途中で止めても、計算した分は残す
      }
      used[key] = routes[key];
      return routes[key];
    },
    save() {
      if (computed) console.log(`海路 ${computed} 本を計算しました（${((Date.now() - t0) / 1000).toFixed(1)} 秒。data/generated/sea_routes.json に保存）`);
      // 使っている海路だけを保存（キーの順にそろえて、差分を小さく）
      const sorted = Object.fromEntries(Object.keys(used).sort().map((k) => [k, used[k]]));
      const text = JSON.stringify(sorted);
      if (!fs.existsSync(routeFile) || fs.readFileSync(routeFile, "utf8") !== text) fs.writeFileSync(routeFile, text);
    },
  };
}

export function buildPeople({ ROOT, DATA, loadDir, warn, cities, polities, events, range, sea }) {
  const raw = loadDir("people");
  if (!raw.length) return { index: [], rulers: {}, full: [] };
  const cityById = new Map(cities.map((c) => [c.id, c]));
  const polityById = new Map(polities.map((p) => [p.id, p]));
  const eventTitles = new Set(events.map((e) => e.title));
  sea ??= seaRoutes(ROOT, DATA);
  const seaRoute = (a, b) => sea.get(a, b);

  const cityName = (c, y) => {
    for (const n of c.names ?? []) if ((n.from == null || y >= n.from) && (n.to == null || y <= n.to)) return n.name;
    return c.name;
  };
  // 英語表記（英語表記モード）。時期別の名前に en がなければ日本語のまま
  const cityNameEn = (c, y) => {
    for (const n of c.names ?? []) if ((n.from == null || y >= n.from) && (n.to == null || y <= n.to)) return n.en ?? n.name;
    return c.en ?? c.name;
  };

  const ids = new Set();
  const full = [];
  const index = [];
  const rulers = {};
  for (const p of raw) {
    const where = `${p._file} の ${p.id ?? "?"}`;
    if (!p.id || !/^[a-z][a-z0-9_]*$/.test(p.id)) {
      warn(`${where}: id は英小文字・数字・_ で書いてください`);
      continue;
    }
    if (ids.has(p.id)) {
      warn(`${where}: 人物 ID の重複`);
      continue;
    }
    ids.add(p.id);
    if (!p.name) warn(`${where}: name がありません`);
    if (typeof p.born !== "number" || typeof p.died !== "number" || p.died < p.born) warn(`${where}: born・died（年の数値）を書いてください`);
    // 役割
    const roles = [];
    for (const [i, r] of (p.roles ?? []).entries()) {
      if (!ROLES.includes(r.role)) warn(`${where}: roles[${i}] の role "${r.role}" は ${ROLES.join("・")} のどれか`);
      if (typeof r.from !== "number") warn(`${where}: roles[${i}] に from がありません`);
      roles.push({ from: r.from, ...(r.to != null ? { to: r.to } : {}), role: r.role, label: String(r.label ?? "") });
    }
    roles.sort((a, b) => a.from - b.from);
    const roleAt = (y) => {
      let cur = roles[0];
      for (const r of roles) if (r.from <= y) cur = r;
      return cur;
    };
    // 立ち寄り先
    const stops = [];
    const legs = [];
    let prev = null;
    let prevStart = -Infinity;
    for (const [i, s] of (p.stops ?? []).entries()) {
      const w = `${where}: stops[${i}]`;
      const y0 = s.year ?? s.from;
      const y1 = s.to ?? s.year ?? s.from;
      if (typeof y0 !== "number") {
        warn(`${w} に year か from がありません`);
        continue;
      }
      if (y0 < prevStart) warn(`${w}（${y0}年）が前の立ち寄り先より前の年です（年の順に並べてください）`);
      if (y1 < y0) warn(`${w}: to が from より前です`);
      if (y0 < p.born - 1 || y1 > p.died + 1) warn(`${w}（${y0}–${y1}）が生没年（${p.born}–${p.died}）の外です`);
      prevStart = y0;
      let at = s.at;
      let place = s.place;
      let placeEn = s.place_en;
      if (s.city) {
        const c = cityById.get(s.city);
        if (!c) warn(`${w}: city "${s.city}" が cities.yaml にありません`);
        else {
          at ??= [c.lon, c.lat];
          if (place == null) placeEn ??= cityNameEn(c, y0);
          place ??= cityName(c, y0);
        }
      }
      if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isFinite) || Math.abs(at[0]) > 180 || Math.abs(at[1]) > 90) {
        warn(`${w}: at: [経度, 緯度] か city を書いてください`);
        continue;
      }
      if (!place) warn(`${w}: place（地名）がありません`);
      if (s.event && !eventTitles.has(s.event)) warn(`${w}: event "${s.event}" という題の出来事がありません`);
      if (s.polity && !polityById.has(s.polity)) warn(`${w}: polity "${s.polity}" は未定義の政体です`);
      if (s.role && !ROLES.includes(s.role)) warn(`${w}: role "${s.role}" は ${ROLES.join("・")} のどれか`);
      if (s.by != null && s.by !== "sea" && s.by !== "land") warn(`${w}: by は sea か land`);
      const via = s.via ?? [];
      if (!Array.isArray(via) || via.some((v) => !Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite))) warn(`${w}: via は [[経度, 緯度], ...]`);
      const r = roleAt(y0);
      const role = s.role ?? r?.role ?? "travel";
      stops.push({
        y0,
        y1,
        place: String(place ?? ""),
        ...(placeEn ? { place_en: String(placeEn) } : {}),
        at: round2(at),
        ...(s.text ? { text: String(s.text) } : {}),
        role,
        ...(s.label ? { label: String(s.label) } : {}),
        ...(s.event ? { event: s.event } : {}),
        ...(s.polity ? { polity: s.polity } : {}),
        ...(s.by === "sea" ? { sea: true } : {}),
        ...(s.major ? { major: true } : {}),
      });
      // 前の立ち寄り先からの道
      if (prev) {
        const pts = [prev, ...via.map((v) => [v[0], v[1]]), at];
        const line = [];
        for (let k = 1; k < pts.length; k++) {
          let seg = null;
          if (s.by === "sea") {
            seg = seaRoute(pts[k - 1], pts[k]);
            if (!seg) warn(`${w}: 海路が見つかりませんでした（via で海の点を足してください）`);
          }
          seg ??= greatCircle(pts[k - 1], pts[k]);
          line.push(...(line.length ? seg.slice(1) : seg));
        }
        legs.push(line);
      } else legs.push([at]);
      prev = at;
    }
    // 経度を全体で続ける（各区間の始まりを前の区間の終わりにそろえる）
    let last = null;
    for (const leg of legs) {
      for (let k = 0; k < leg.length; k++) {
        const q = [...leg[k]];
        const ref = k === 0 ? last : leg[k - 1];
        if (ref) {
          while (q[0] - ref[0] > 180) q[0] -= 360;
          while (q[0] - ref[0] < -180) q[0] += 360;
        }
        leg[k] = round2(q);
      }
      last = leg[leg.length - 1];
    }
    // 君主としての記録（国のカードの君主名から人物へ）
    const aliases = [...new Set([p.name, ...(p.aliases ?? [])].filter(Boolean).map(String))];
    const keys = aliases.map(normName).filter((x) => x.length >= 2);
    for (const pr of p.rulers ?? []) {
      const pid = typeof pr === "string" ? pr : pr.polity;
      const pol = polityById.get(pid);
      if (!pol) {
        warn(`${where}: rulers の polity "${pid}" は未定義の政体です`);
        continue;
      }
      let n = 0;
      for (const r of pol.rulers ?? []) {
        const nn = normName(r.name);
        if (r.from < p.born || r.from > p.died) continue;
        if (!keys.some((k) => nn.includes(k))) continue;
        rulers[`${pid}|${r.name}`] = p.id;
        n++;
      }
      if (!n) warn(`${where}: ${pid} の君主に、この人物の名前（name・aliases）が見つかりません`);
    }
    if (!stops.length) warn(`${where}: stops がありません`);
    const kinds = [...new Set(roles.map((r) => r.role))];
    full.push({
      id: p.id,
      name: p.name,
      ...(p.reading ? { reading: p.reading } : {}),
      born: p.born,
      died: p.died,
      ...(p.summary ? { summary: String(p.summary) } : {}),
      roles,
      stops,
      legs,
      ...(p.source ? { source: p.source } : {}),
    });
    index.push({
      id: p.id,
      name: p.name,
      aliases: aliases.filter((a) => a !== p.name),
      ...(p.en ? { en: p.en } : {}),
      born: p.born,
      died: p.died,
      role: p.title ? String(p.title) : (roleAt(p.born + Math.round((p.died - p.born) * 0.6))?.label ?? ""),
      kinds,
      // 出来事の文の中の名前をリンクにするか（同じ名前の別人が多い人物は false）
      ...(p.link_text === false ? { noText: true } : {}),
    });
    const first = stops[0];
    if (first && (first.y0 < range[0] || p.died < range[0])) warn(`${where}: 表示範囲（${range[0]}年〜）より前の人物です`);
  }
  return { index, rulers, full };
}
