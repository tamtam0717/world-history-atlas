// 「世界をめぐる流れ」（data/flows、docs/flows-format.md）を検証し、地図で使う形にする。build_data.mjs から呼ぶ。
//
// 経由地（via）は data/cities.yaml の都市 ID・data/flows/_waypoints.yaml の ID・[経度, 緯度] のどれか。
// 区間ごとに大円（地球儀の上の最短の道）に沿って点を足し（DENSIFY_DEG 度おき）、経度は日付変更線をまたいでも
// 連続するように ±360 してつなぐ（例：太平洋を西へ渡ると -160 → -190）。地図で描くときに ±180 で切る。

import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

const KINDS = ["goods", "people", "forced"];
const DENSIFY_DEG = 1.2;
const R2D = 180 / Math.PI;
const D2R = Math.PI / 180;

/** 2 点の間の大円の上に点を足す（端の点は含めない） */
function densify(a, b) {
  const [l1, p1] = [a[0] * D2R, a[1] * D2R];
  const [l2, p2] = [b[0] * D2R, b[1] * D2R];
  const v1 = [Math.cos(p1) * Math.cos(l1), Math.cos(p1) * Math.sin(l1), Math.sin(p1)];
  const v2 = [Math.cos(p2) * Math.cos(l2), Math.cos(p2) * Math.sin(l2), Math.sin(p2)];
  const dot = Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]));
  const ang = Math.acos(dot);
  const n = Math.ceil((ang * R2D) / DENSIFY_DEG);
  const out = [];
  if (n <= 1 || ang < 1e-9) return out;
  const s = Math.sin(ang);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const k1 = Math.sin((1 - t) * ang) / s;
    const k2 = Math.sin(t * ang) / s;
    const x = k1 * v1[0] + k2 * v2[0];
    const y = k1 * v1[1] + k2 * v2[1];
    const z = k1 * v1[2] + k2 * v2[2];
    out.push([Math.atan2(y, x) * R2D, Math.atan2(z, Math.hypot(x, y)) * R2D]);
  }
  return out;
}

/** 区間の長さ（km） */
function distKm(a, b) {
  const p1 = a[1] * D2R;
  const p2 = b[1] * D2R;
  const dl = (b[0] - a[0]) * D2R;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function buildFlows({ dataDir, loadDir, cities, movementIds, warn }) {
  const wpFile = path.join(dataDir, "flows", "_waypoints.yaml");
  const waypoints = fs.existsSync(wpFile) ? (YAML.parse(fs.readFileSync(wpFile, "utf8")) ?? []) : [];
  const points = new Map();
  for (const c of cities) if (typeof c.lon === "number" && typeof c.lat === "number") points.set(c.id, { name: c.name, at: [c.lon, c.lat] });
  for (const w of waypoints) {
    if (!w?.id || typeof w.lon !== "number" || typeof w.lat !== "number") {
      warn(`flows/_waypoints.yaml: id・lon・lat のない経由地（${JSON.stringify(w)}）`);
      continue;
    }
    if (points.has(w.id)) warn(`flows/_waypoints.yaml: "${w.id}" は cities.yaml か経由地の一覧にすでにあります`);
    points.set(w.id, { name: w.name ?? w.id, at: [w.lon, w.lat] });
  }

  const checkCurve = (c, where, label) => {
    if (!Array.isArray(c) || !c.length) {
      warn(`${where}: ${label} がありません`);
      return [];
    }
    let prev = -Infinity;
    const out = [];
    for (const pt of c) {
      if (!Array.isArray(pt) || pt.length !== 2 || typeof pt[0] !== "number" || typeof pt[1] !== "number") {
        warn(`${where}: ${label} の点は [年, 値] の形で書いてください（${JSON.stringify(pt)}）`);
        continue;
      }
      if (pt[0] <= prev) warn(`${where}: ${label} の年は昇順で、同じ年を重ねないでください（${pt[0]}）`);
      if (pt[1] < 0 || pt[1] > 1) warn(`${where}: ${label} の値は 0〜1 で書いてください（${pt[0]}年 ${pt[1]}）`);
      prev = pt[0];
      out.push(pt);
    }
    return out;
  };

  const flows = [];
  const ids = new Set();
  for (const f of loadDir("flows")) {
    const where = `${f._file} の ${f.id ?? "(id なし)"}`;
    if (!f.id || !f.name) {
      warn(`${where}: 流れには id と name が必要です`);
      continue;
    }
    if (ids.has(f.id)) {
      warn(`${where}: 流れの ID の重複 "${f.id}"`);
      continue;
    }
    ids.add(f.id);
    if (!KINDS.includes(f.kind)) warn(`${where}: kind は ${KINDS.join(" / ")} のいずれか（"${f.kind}"）`);
    if (!/^#[0-9a-f]{6}$/i.test(f.color ?? "")) warn(`${where}: color は "#rrggbb" で書いてください`);
    const movements = (f.movements ?? []).filter((m) => {
      if (movementIds.has(m)) return true;
      warn(`${where}: 潮流 "${m}" が data/movements にありません`);
      return false;
    });
    const volume = checkCurve(f.volume, where, "volume");
    const momentum = f.momentum ? checkCurve(f.momentum, where, "momentum") : undefined;
    if (!f.text) warn(`${where}: text（説明）がありません`);
    if (!f.sources?.length && !f.source) warn(`${where}: sources（量の曲線の出典）がありません`);
    const sources = (f.sources ?? []).map((s) => (typeof s === "string" ? (/^https?:/.test(s) ? { title: s, url: s } : { title: s }) : s));
    const figures = (f.figures ?? []).filter((x) => {
      if (typeof x?.year === "number" && typeof x?.text === "string") return true;
      warn(`${where}: figures は {year, text} で書いてください（${JSON.stringify(x)}）`);
      return false;
    });
    figures.sort((a, b) => a.year - b.year);
    const routes = [];
    const rids = new Set();
    for (const [i, r] of (f.routes ?? []).entries()) {
      const w = `${where} の routes ${i + 1} 番目（${r.id ?? "id なし"}）`;
      if (!r.id) warn(`${w}: id がありません`);
      else if (rids.has(r.id)) warn(`${w}: 航路の ID の重複`);
      rids.add(r.id);
      if (typeof r.from !== "number" || typeof r.to !== "number" || r.from > r.to) warn(`${w}: from・to（年）を from ≦ to で書いてください`);
      let share = r.share ?? 1;
      if (Array.isArray(share)) share = checkCurve(share, w, "share");
      else if (typeof share !== "number" || share < 0 || share > 1) {
        warn(`${w}: share は 0〜1 の数か [年, 割合] の曲線で書いてください`);
        share = 1;
      }
      const via = [];
      for (const v of r.via ?? []) {
        if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number")) {
          if (Math.abs(v[0]) > 180 || Math.abs(v[1]) > 90) warn(`${w}: 経由地の座標が範囲外 ${JSON.stringify(v)}`);
          via.push(v);
          continue;
        }
        // "~id"：その経由地までの区間は陸路・川（tools/check_flows.py で陸地との重なりを数えない）
        const id = typeof v === "string" ? v.replace(/^~/, "") : null;
        if (id && points.has(id)) via.push(points.get(id).at);
        else warn(`${w}: 経由地 "${JSON.stringify(v)}" が cities.yaml・flows/_waypoints.yaml にありません`);
      }
      if (via.length < 2) {
        warn(`${w}: via に 2 つ以上の経由地が必要です`);
        continue;
      }
      if (r.mode && !["sea", "land"].includes(r.mode)) warn(`${w}: mode は sea か land`);
      if (r.land) warn(`${w}: land は使いません。陸路・川の区間は、行き先の経由地に "~" を付けて書いてください（例 "~seville"）`);
      // 大円に沿って点を足し、経度を連続させる
      const pts = [via[0]];
      let km = 0;
      for (let k = 1; k < via.length; k++) {
        km += distKm(via[k - 1], via[k]);
        for (const p of densify(via[k - 1], via[k])) pts.push(p);
        pts.push(via[k]);
      }
      const flat = [];
      let prev = null;
      for (const [lon0, lat] of pts) {
        let lon = lon0;
        if (prev != null) {
          while (lon - prev > 180) lon -= 360;
          while (lon - prev < -180) lon += 360;
        }
        prev = lon;
        flat.push(Math.round(lon * 100) / 100, Math.round(lat * 100) / 100);
      }
      routes.push({
        id: r.id,
        name: r.name ?? r.id,
        from: r.from,
        to: r.to,
        share,
        ...((r.both ?? f.both) ? { both: true } : {}),
        ...(r.secondary ? { secondary: true } : {}),
        ...(r.mode === "land" ? { land: true } : {}),
        km: Math.round(km),
        path: flat,
      });
    }
    if (!routes.length) warn(`${where}: routes がありません`);
    const { _file, routes: _r, volume: _v, momentum: _m, sources: _s, figures: _f, movements: _mv, both: _b, ...rest } = f;
    flows.push({ ...rest, movements, volume, ...(momentum ? { momentum } : {}), figures, sources, routes });
  }
  return flows;
}
