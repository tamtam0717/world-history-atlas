// 「戦役の再生」（data/campaigns/*.yaml。docs/data-format.md の「戦役」）を検証し、
// 地図で再生するための軍の道筋（経緯度・時刻・兵力の点列）を作る。build_data.mjs から呼ぶ。
//
// - 日付は "1812-06-24"（日）・"1237-12"（月。15日として扱う）・1236（年。7月1日として扱う）。
//   内部では 1970-01-01 からの日数（Date.UTC。1582 年より前も同じ数え方。史料の日付をそのまま並べるだけなので暦の違いは問わない）。
// - 軍の道（route）は立ち寄り先（日付・場所・兵力）の列。間は陸なら大円（約 15 km ごとに点）、by: sea は人物と同じ海路（A*）、via で経由点。
//   点ごとに時刻（距離に比例）と兵力（時刻に比例して前後の兵力を補間）を持たせる（画面は時刻から位置と幅を補間する）。
// - 出力：atlas.json に一覧（campaigns：名前・年・指揮官・関係する出来事）、public/data/campaigns.json に本体（戦役を選んだときに読む）。

import { greatCircle } from "./people.mjs";

const DAY = 86400000;
const r3 = (x) => Math.round(x * 1000) / 1000;
const r2 = (x) => Math.round(x * 100) / 100;

/** 日付 → [日数, 精度]。精度は "day" | "month" | "year" */
export function parseDate(v) {
  if (typeof v === "number" && Number.isInteger(v)) return [Date.UTC(v, 6, 1) / DAY, "year"];
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{3,4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (+m[1] < 100) d.setUTCFullYear(+m[1]);
    if (d.getUTCMonth() !== +m[2] - 1) return null;
    return [d.getTime() / DAY, "day"];
  }
  m = s.match(/^(\d{3,4})-(\d{1,2})$/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return [Date.UTC(+m[1], +m[2] - 1, 15) / DAY, "month"];
  m = s.match(/^(\d{3,4})$/);
  if (m) return [Date.UTC(+m[1], 6, 1) / DAY, "year"];
  return null;
}
const yearOf = (t) => new Date(Math.round(t) * DAY).getUTCFullYear();

/** 政体の色（地図の淡い塗り）を、地図の上で目立つ濃い色にする */
export function deepen(hex) {
  const m = String(hex ?? "").match(/^#([0-9a-f]{6})$/i);
  if (!m) return "#7a4a2a";
  const n = parseInt(m[1], 16);
  let [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  let h = 0;
  const l0 = (mx + mn) / 2;
  const d = mx - mn;
  const s0 = d === 0 ? 0 : d / (1 - Math.abs(2 * l0 - 1));
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = Math.max(0.42, Math.min(0.75, s0 * 1.1));
  const l = 0.4;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const mm = l - c / 2;
  [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const hx = (v) => Math.round((v + mm) * 255).toString(16).padStart(2, "0");
  return `#${hx(r)}${hx(g)}${hx(b)}`;
}

/** 同じ側の軍の色：色相は側の色のまま、明るさだけ変える（何番目の軍か） */
const VARIANTS = [0, 0.3, -0.3, 0.5, -0.45, 0.15, -0.15];
export function variant(hex, k) {
  const m = String(hex ?? "").match(/^#([0-9a-f]{6})$/i);
  if (!m) return hex;
  const f = VARIANTS[k % VARIANTS.length];
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(f >= 0 ? v + (255 - v) * f : v * (1 + f)));
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
}

const KINDS = ["battle", "siege", "sack", "fire", "crossing", "treaty", "event"];

export function buildCampaigns({ loadDir, warn, cities, polities, events, people, sea, range }) {
  const raw = loadDir("campaigns");
  const cityById = new Map(cities.map((c) => [c.id, c]));
  const polityById = new Map(polities.map((p) => [p.id, p]));
  const eventTitles = new Map(events.map((e) => [e.title, e]));
  const personIds = new Set(people.map((p) => p.id));
  const cityName = (c, y) => {
    for (const n of c.names ?? []) if ((n.from == null || y >= n.from) && (n.to == null || y <= n.to)) return n.name;
    return c.name;
  };
  const ids = new Set();
  const index = [];
  const full = [];

  for (const c of raw) {
    const where = `${c._file} の ${c.id ?? "?"}`;
    if (!c.id || !/^[a-z][a-z0-9_]*$/.test(c.id)) {
      warn(`${where}: id は英小文字・数字・_ で書いてください`);
      continue;
    }
    if (ids.has(c.id)) {
      warn(`${where}: 戦役 ID の重複`);
      continue;
    }
    ids.add(c.id);
    const date = (v, w) => {
      const d = parseDate(v);
      if (!d) warn(`${where}: ${w} の日付 "${v}" は 1812-06-24・1237-12・1236 の形で書いてください`);
      return d;
    };
    const s0 = date(c.start, "start");
    const s1 = date(c.end, "end");
    if (!s0 || !s1) continue;
    const [T0, T1] = [s0[0], s1[0]];
    if (T1 < T0) warn(`${where}: end が start より前です`);
    const y0 = yearOf(T0);
    const y1 = yearOf(T1);
    if (y0 < range[0] || y1 > range[1]) warn(`${where}: 表示範囲（${range.join("–")}）の外です`);
    const inRange = (t, w) => {
      if (t < T0 - 0.5 || t > T1 + 0.5) warn(`${where}: ${w} が戦役の期間（${c.start}〜${c.end}）の外です`);
    };
    const place = (x, w, t) => {
      let at = x.at;
      let name = x.place;
      if (x.city) {
        const ct = cityById.get(x.city);
        if (!ct) warn(`${w}: city "${x.city}" が cities.yaml にありません`);
        else {
          at ??= [ct.lon, ct.lat];
          name ??= cityName(ct, yearOf(t));
        }
      }
      if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isFinite) || Math.abs(at[0]) > 180 || Math.abs(at[1]) > 90) {
        warn(`${w}: at: [経度, 緯度] か city を書いてください`);
        return null;
      }
      if (!name) warn(`${w}: place（地名）がありません`);
      return { at: [r3(at[0]), r3(at[1])], name: String(name ?? "") };
    };

    // 陣営
    const sides = [];
    const sideIds = new Set();
    for (const [i, s] of (c.sides ?? []).entries()) {
      const w = `${where}: sides[${i}]`;
      if (!s.id || !s.name) warn(`${w}: id と name を書いてください`);
      for (const p of s.polities ?? []) if (!polityById.has(p)) warn(`${w}: polity "${p}" は未定義の政体です`);
      const base = polityById.get(s.polities?.[0])?.color;
      sides.push({ id: s.id, name: String(s.name), color: s.color ?? deepen(base), polities: s.polities ?? [], ...(s.note ? { note: String(s.note) } : {}) });
      sideIds.add(s.id);
    }
    if (sides.length < 2) warn(`${where}: sides は 2 つ以上`);
    const sideColor = (id) => sides.find((s) => s.id === id)?.color ?? "#777";
    const sideCount = new Map();

    // 段階
    const phases = [];
    let prevT = -Infinity;
    for (const [i, p] of (c.phases ?? []).entries()) {
      const w = `phases[${i}]（${p.title ?? ""}）`;
      const a = date(p.from, w);
      const b = date(p.to ?? p.from, w);
      if (!a || !b) continue;
      if (a[0] < prevT) warn(`${where}: ${w} が前の段階より前です（日付の順に）`);
      prevT = a[0];
      inRange(a[0], w);
      inRange(b[0], w);
      if (!p.title) warn(`${where}: ${w} に title がありません`);
      // 「to」は日の終わりまで（"1812-07-28" は 28 日いっぱい）。月・年の精度ならその月・年の終わりまで
      const end = b[1] === "day" ? b[0] + 1 : b[1] === "month" ? b[0] + 15 : b[0] + 183;
      const start = a[1] === "day" ? a[0] : a[1] === "month" ? a[0] - 14 : a[0] - 181;
      phases.push({
        t0: r2(Math.max(T0, start)),
        t1: r2(Math.min(T1 + 1, end)),
        title: String(p.title ?? ""),
        ...(p.text ? { text: String(p.text) } : {}),
        ...(p.major ? { major: true } : {}),
        prec: a[1],
      });
    }
    if (!phases.length) warn(`${where}: phases がありません`);

    // 軍
    const armies = [];
    const armyIds = new Set();
    for (const [i, a] of (c.armies ?? []).entries()) {
      const w0 = `${where}: armies[${i}]（${a.name ?? a.id ?? ""}）`;
      if (!a.id || armyIds.has(a.id)) warn(`${w0}: id がないか重複しています`);
      armyIds.add(a.id);
      if (!sideIds.has(a.side)) warn(`${w0}: side "${a.side}" は sides にありません`);
      if (a.polity && !polityById.has(a.polity)) warn(`${w0}: polity "${a.polity}" は未定義の政体です`);
      // 帯の色相は側の色に固定（敵味方が一目で分かるように）。同じ側の何番目の軍かで明るさを変える
      const nth = sideCount.get(a.side) ?? 0;
      sideCount.set(a.side, nth + 1);
      const color = a.color ?? variant(sideColor(a.side), nth);
      const P = []; // 点 [lon, lat]
      const Tt = []; // 時刻
      const S = []; // 兵力
      const R = []; // その点に着くまでの道が退却か
      const wps = [];
      let prev = null;
      let lastT = -Infinity;
      let lastS = null;
      for (const [k, x] of (a.route ?? []).entries()) {
        const w = `${w0}: route[${k}]`;
        const d0 = date(x.date ?? x.from, w);
        const d1 = date(x.to ?? x.date ?? x.from, w);
        if (!d0 || !d1) continue;
        const ta = d0[0];
        const tb = Math.max(ta, d1[0]);
        if (ta < lastT) warn(`${w}（${x.date ?? x.from}）が前の立ち寄り先より前です`);
        inRange(ta, `${w0} route[${k}]`);
        const pl = place(x, w, ta);
        if (!pl) continue;
        if (x.strength != null && !(Number.isFinite(x.strength) && x.strength >= 0)) warn(`${w}: strength は人数（数値）`);
        const st = Number.isFinite(x.strength) ? x.strength : lastS;
        if (x.by != null && x.by !== "sea" && x.by !== "land") warn(`${w}: by は sea か land`);
        const via = x.via ?? [];
        if (!Array.isArray(via) || via.some((v) => !Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite))) warn(`${w}: via は [[経度, 緯度], ...]`);
        const retreat = !!x.retreat;
        if (prev) {
          // 前の点からの道（時刻は距離に比例）
          const pts = [prev.at, ...via, pl.at];
          const line = [];
          for (let q = 1; q < pts.length; q++) {
            let seg = null;
            if (x.by === "sea") {
              seg = sea.get(pts[q - 1], pts[q]);
              if (!seg) warn(`${w}: 海路が見つかりませんでした（via で海の点を足してください）`);
            }
            seg ??= greatCircle(pts[q - 1], pts[q], 15);
            line.push(...(line.length ? seg.slice(1) : seg));
          }
          const cum = [0];
          for (let q = 1; q < line.length; q++) cum.push(cum[q - 1] + Math.hypot((line[q][0] - line[q - 1][0]) * Math.cos((line[q][1] * Math.PI) / 180), line[q][1] - line[q - 1][1]));
          const L = cum[cum.length - 1] || 1;
          // 時間をかけずに離れた場所へ移る（瞬間移動）のは書き間違い。約 5 km 以上を 0 日で動く点は警告
          if (ta - lastT < 0.01 && cum[cum.length - 1] > 0.05) warn(`${w}（${pl.name}）: 前の点と同じ日に別の場所へ移っています（瞬間移動になります）`);
          const tStart = lastT;
          const sStart = lastS;
          for (let q = 1; q < line.length; q++) {
            const f = cum[q] / L;
            P.push(line[q]);
            Tt.push(tStart + (ta - tStart) * f);
            S.push(sStart != null && st != null ? sStart + (st - sStart) * f : (st ?? sStart));
            R.push(retreat ? 1 : 0);
          }
          if (line.length < 2) {
            P.push(pl.at);
            Tt.push(ta);
            S.push(st);
            R.push(retreat ? 1 : 0);
          }
        } else {
          P.push(pl.at);
          Tt.push(ta);
          S.push(st);
          R.push(0);
        }
        // 滞在（from〜to）：同じ場所に、出発の時刻の点を足す
        const st2 = Number.isFinite(x.strength_end) ? x.strength_end : st;
        if (tb > ta) {
          P.push(pl.at);
          Tt.push(tb);
          S.push(st2);
          R.push(retreat ? 1 : 0);
        }
        wps.push({
          t0: r2(ta),
          t1: r2(tb),
          place: pl.name,
          at: pl.at,
          prec: d0[1],
          ...(st != null ? { s: st } : {}),
          ...(x.text ? { text: String(x.text) } : {}),
          ...(retreat ? { retreat: true } : {}),
        });
        prev = pl;
        lastT = tb;
        lastS = st2;
      }
      if (wps.length < 1) warn(`${w0}: route がありません`);
      if (S.every((v) => v == null)) warn(`${w0}: strength（兵力）が 1 つもありません`);
      // 兵力のない最初の点は、最初に書かれた兵力にする
      const firstS = S.find((v) => v != null) ?? 0;
      for (let q = 0; q < S.length && S[q] == null; q++) S[q] = firstS;
      if (a.end != null && !["hold", "fade", "merge"].includes(a.end)) warn(`${w0}: end は hold・fade・merge のどれか`);
      armies.push({
        id: a.id,
        name: String(a.name ?? a.id),
        side: a.side,
        color,
        ...(a.leader ? { leader: String(a.leader) } : {}),
        ...(a.note ? { note: String(a.note) } : {}),
        ...(a.minor ? { minor: true } : {}),
        end: a.end ?? "hold",
        p: P.flat().map(r3),
        t: Tt.map(r2),
        s: S.map((v) => Math.round(v)),
        r: R,
        wp: wps,
      });
    }

    // 戦い・包囲など
    const battles = [];
    for (const [i, b] of (c.battles ?? []).entries()) {
      const w = `${where}: battles[${i}]（${b.name ?? ""}）`;
      const d0 = date(b.date ?? b.from, w);
      const d1 = date(b.to ?? b.date ?? b.from, w);
      if (!d0 || !d1) continue;
      inRange(d0[0], w);
      const pl = place(b, w, d0[0]);
      if (!pl) continue;
      if (!b.name) warn(`${w}: name がありません`);
      const kind = b.kind ?? "battle";
      if (!KINDS.includes(kind)) warn(`${w}: kind は ${KINDS.join("・")} のどれか`);
      if (b.winner != null && !sideIds.has(b.winner)) warn(`${w}: winner "${b.winner}" は sides にありません`);
      for (const key of ["strength", "losses"]) {
        for (const k of Object.keys(b[key] ?? {})) if (!sideIds.has(k)) warn(`${w}: ${key} の "${k}" は sides にありません`);
      }
      if (b.event && !eventTitles.has(b.event)) warn(`${w}: event "${b.event}" という題の出来事がありません`);
      if (b.major && !b.en) warn(`${w}: 地図に名前を出す戦い（major）に英語表記 en がありません`);
      battles.push({
        t0: r2(d0[0]),
        t1: r2(d1[1] === "day" ? d1[0] + 0.99 : d1[0]),
        prec: d0[1],
        name: String(b.name ?? ""),
        ...(b.en ? { en: String(b.en) } : {}),
        place: pl.name,
        at: pl.at,
        kind,
        ...(b.winner ? { winner: b.winner } : {}),
        ...(b.result ? { result: String(b.result) } : {}),
        ...(b.text ? { text: String(b.text) } : {}),
        ...(b.strength ? { strength: b.strength } : {}),
        ...(b.losses ? { losses: b.losses } : {}),
        ...(b.event ? { event: b.event, ey: eventTitles.get(b.event).year } : {}),
        ...(b.major ? { major: true } : {}),
      });
    }
    battles.sort((a, b) => a.t0 - b.t0);

    // 気温（ミナールの図の下段のように。任意）
    const temps = [];
    for (const [i, x] of (c.temps ?? []).entries()) {
      const d = date(x.date, `temps[${i}]`);
      if (!d) continue;
      if (!Number.isFinite(x.c)) warn(`${where}: temps[${i}] の c（摂氏）がありません`);
      temps.push({ t: r2(d[0]), c: x.c, ...(x.place ? { place: String(x.place) } : {}) });
    }

    // 関係する出来事（パネルの出来事に ▶ を出す）
    const evs = [...new Set([...(c.events ?? []), ...battles.filter((b) => b.event).map((b) => b.event)])];
    for (const e of c.events ?? []) if (!eventTitles.has(e)) warn(`${where}: events の "${e}" という題の出来事がありません`);
    const leaders = (c.leaders ?? []).filter((l) => personIds.has(l));
    for (const l of c.leaders ?? []) if (!personIds.has(l)) warn(`${where}: leaders の "${l}" は人物（data/people）の ID ではありません`);
    if (!c.sources && !c.source) warn(`${where}: sources（出典）がありません`);

    const maxS = Math.max(1, ...armies.flatMap((a) => a.s));
    full.push({
      id: c.id,
      name: String(c.name),
      ...(c.war ? { war: String(c.war) } : {}),
      t0: T0,
      t1: T1 + 1,
      summary: String(c.summary ?? ""),
      ...(c.note ? { note: String(c.note) } : {}),
      calendar: c.calendar ? String(c.calendar) : null,
      scale: c.scale ?? maxS,
      sides,
      phases,
      armies,
      battles,
      ...(temps.length ? { temps } : {}),
      sources: [].concat(c.sources ?? c.source ?? []).map(String),
    });
    index.push({
      id: c.id,
      name: String(c.name),
      ...(c.en ? { en: String(c.en) } : {}),
      aliases: (c.aliases ?? []).map(String),
      y0,
      y1,
      leaders,
      events: evs.filter((e) => eventTitles.has(e)),
      sides: sides.map((s) => ({ name: s.name, color: s.color })),
    });
  }
  return { index, full };
}
