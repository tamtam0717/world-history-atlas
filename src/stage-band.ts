// 「〇〇史」の帯（スライダーの下）：舞台（現代の国の範囲＝高さ 100%）を、年ごとにどの国がどれだけ持っていたかの積み上げ。
// 統一（1色で上まで埋まる）と分裂（何色にも割れる）が、文字を読まずに見える。
//
// - 当事者（history.ts の StageInfo の当事者。植民地の当事者は本国の政体として数える）はその国の色＋光沢、
//   当事者でない国は淡い色、小さな国（どの年も舞台の 2.5% 未満）はまとめて斜線、所属なしの土地は点描。
// - 王国の外枠（政体の frame。中世のフランス王国・神聖ローマ帝国など）は、諸侯の土地も含めた広さを破線で。
// - 今の年は白い印、節目は下の刻み。押す・なぞる（ドラッグ）とその年へ。PC ではなぞると内訳が出る。
//
// 計算は舞台を最初に開いたときに一度だけ（舞台のピースだけを見るので軽い）。描画は幅が変わるときだけで、年を動かしても印を動かすだけ。
// 置き場所は host（中身はこのモジュールが全部作る）。スマホの操作部が変わっても host を移せば動く。

import type { AtlasIndex } from "./data";
import { fallbackColor } from "./data";
import type { Stage, StageInfo } from "./history";

/** どの年もこの割合に届かない当事者でない国は「小さな国」（斜線）にまとめる */
const SMALL = 0.025;

interface Layer {
  pi: number;
  id: string;
  color: string;
  /** 舞台の面積に対する割合（年ごと） */
  share: Float32Array;
  /** 当事者の年 */
  member: Uint8Array;
  isMember: boolean;
  first: number;
  last: number;
  base: Float32Array;
  /** 王国の外枠：owner か overlord の土地の割合（frame のある政体だけ） */
  frame?: Float32Array;
}

interface BandData {
  key: string;
  y0: number;
  n: number;
  total: number;
  layers: Layer[];
  other: Float32Array;
  otherBase: Float32Array;
  /** 所属のある土地の合計（その上が所属なし） */
  top: Float32Array;
  /** 計算にかかった時間（ms） */
  ms: number;
}

interface AreaPart {
  y0: number;
  n: number;
  total: number;
  /** 政体の番号 → 年ごとの舞台の中の面積 */
  own: Map<number, Float64Array>;
  /** 外枠の政体の番号 → owner か overlord の面積 */
  broad: Map<number, Float64Array>;
}

export interface StageBandOptions {
  idx: AtlasIndex;
  range: [number, number];
  /** ピースの面積（km²。polity-milestones.ts の pieceAreas） */
  areas: () => Float64Array;
  /** 年を選んだとき（snap：押しただけなら近い節目に吸い付く） */
  onPick: (year: number, snap: boolean) => void;
  /** 帯が出た・消えたとき（スマホの下シートの高さを合わせる） */
  onResize?: () => void;
}

const SVGNS = "http://www.w3.org/2000/svg";
const r1 = (v: number) => Math.round(v * 10) / 10;
const pctTxt = (v: number) => (v * 100 >= 9.95 ? Math.round(v * 100) : (v * 100).toFixed(1)) + "%";

export class StageBand {
  private svgWrap: HTMLDivElement;
  private ticksEl: HTMLDivElement;
  private nowEl: HTMLElement;
  private hoverEl: HTMLElement;
  private tip: HTMLDivElement;
  private areaCache = new Map<string, AreaPart>();
  private dataCache = new WeakMap<StageInfo, BandData>();
  private data: BandData | null = null;
  private info: StageInfo | null = null;
  private msKey = "";
  private drawnKey = "";
  private width = 0;
  private year = 0;
  private uid = 0;
  /** 直近の計算時間（確かめ用） */
  lastComputeMs = 0;

  constructor(
    private host: HTMLElement,
    private o: StageBandOptions,
  ) {
    host.classList.add("stage-band");
    host.innerHTML = `<div class="sb-plot"><div class="sb-svg"></div><i class="sb-hover"></i><i class="sb-now"></i></div><div class="sb-ticks"></div>`;
    this.svgWrap = host.querySelector(".sb-svg")!;
    this.ticksEl = host.querySelector(".sb-ticks")!;
    this.nowEl = host.querySelector(".sb-now")!;
    this.hoverEl = host.querySelector(".sb-hover")!;
    this.tip = document.createElement("div");
    this.tip.className = "sb-tip";
    this.tip.setAttribute("role", "tooltip");
    document.body.appendChild(this.tip);
    this.bindPointer();
    new ResizeObserver(() => {
      const w = Math.round(this.svgWrap.clientWidth);
      if (w && w !== this.width && this.data) this.draw(false);
    }).observe(host);
  }

  /** 「〇〇史」を出す（null で隠す）。同じ舞台・当事者なら何もしない */
  set(info: StageInfo | null, milestoneYears: number[]) {
    const was = !this.host.hidden;
    this.host.hidden = !info;
    if (!info) {
      this.info = this.data = null;
      this.drawnKey = "";
      this.hideTip();
      if (was) this.o.onResize?.();
      return;
    }
    if (info !== this.info) {
      this.info = info;
      let d = this.dataCache.get(info);
      if (!d) {
        d = this.compute(info);
        this.dataCache.set(info, d);
      }
      this.data = d;
      this.lastComputeMs = d.ms;
    }
    const d = this.data!;
    const mk = milestoneYears.join(",");
    if (d.key !== this.drawnKey) {
      // 舞台が替わったときだけ左から現れる（同じ舞台で当事者の基準が替わったときは描き直すだけ）
      const reveal = this.drawnKey.split("|")[0] !== d.key.split("|")[0];
      this.drawnKey = d.key;
      this.draw(reveal);
      this.msKey = "";
    }
    if (mk !== this.msKey) {
      this.msKey = mk;
      this.drawTicks(milestoneYears);
    }
    if (!was) this.o.onResize?.();
  }

  /** 今の年の印を動かす（年を動かすたびに呼ぶ。描き直さない） */
  setYear(year: number) {
    this.year = year;
    const d = this.data;
    if (!d) return;
    this.nowEl.style.left = `${(((year - d.y0 + 0.5) / d.n) * 100).toFixed(3)}%`;
  }

  // ---- 計算 ----

  private areaPart(stage: Stage): AreaPart {
    const hit = this.areaCache.get(stage.key);
    if (hit) return hit;
    const { idx } = this.o;
    const atlas = idx.atlas;
    const [y0, y1] = this.o.range;
    const n = y1 - y0 + 1;
    const areas = this.o.areas();
    const frames = new Set<number>();
    atlas.polities.forEach((p, i) => p.frame && frames.add(i));
    const own = new Map<number, Float64Array>();
    const broad = new Map<number, Float64Array>();
    const add = (m: Map<number, Float64Array>, pi: number, from: number, to: number, a: number) => {
      let d = m.get(pi);
      if (!d) m.set(pi, (d = new Float64Array(n + 1)));
      d[from - y0] += a;
      d[to - y0] -= a;
    };
    let total = 0;
    for (const i of stage.pieces) {
      const a = areas[i] ?? 0;
      total += a;
      const tl = atlas.pieceTimelines[i];
      if (!tl?.length || !a) continue;
      for (let k = 0; k < tl.length; k++) {
        const s = tl[k];
        const from = Math.max(y0, s[0]);
        const to = Math.min(y1 + 1, k + 1 < tl.length ? tl[k + 1][0] : y1 + 1);
        if (from >= to) continue;
        if (s[1] >= 0) add(own, s[1], from, to, a);
        if (frames.has(s[1])) add(broad, s[1], from, to, a);
        if (s[2] !== s[1] && frames.has(s[2])) add(broad, s[2], from, to, a);
      }
    }
    const cum = (m: Map<number, Float64Array>) => {
      for (const [k, d] of m) {
        const out = new Float64Array(n);
        let v = 0;
        for (let j = 0; j < n; j++) out[j] = v += d[j];
        m.set(k, out);
      }
    };
    cum(own);
    cum(broad);
    const part = { y0, n, total, own, broad };
    this.areaCache.set(stage.key, part);
    return part;
  }

  private compute(info: StageInfo): BandData {
    const t0 = performance.now();
    const { idx } = this.o;
    const atlas = idx.atlas;
    const A = this.areaPart(info.stage);
    const { y0, n, total, own, broad } = A;
    const inv = total > 0 ? 1 / total : 0;
    // 当事者（植民地の当事者は本国の政体の層を当事者の色に）
    const member = new Map<number, Uint8Array>();
    for (let j = 0; j < n; j++) {
      for (const m of info.membersAt(y0 + j)) {
        const pi = idx.polityIndex.get(m.unit.kind === "polity" ? m.unit.id : m.unit.ref.parent);
        if (pi === undefined) continue;
        let a = member.get(pi);
        if (!a) member.set(pi, (a = new Uint8Array(n)));
        a[j] = 1;
      }
    }
    const layers: Layer[] = [];
    const other = new Float32Array(n);
    const ids = new Set<number>([...own.keys(), ...member.keys()]);
    for (const pi of ids) {
      const area = own.get(pi);
      const share = new Float32Array(n);
      let mx = 0;
      let first = -1;
      let last = -1;
      if (area)
        for (let j = 0; j < n; j++) {
          const v = area[j] * inv;
          share[j] = v;
          if (v > 1e-6) {
            if (first < 0) first = j;
            last = j;
          }
          if (v > mx) mx = v;
        }
      const mem = member.get(pi);
      const p = atlas.polities[pi];
      let frame: Float32Array | undefined;
      const b = broad.get(pi);
      if (b && p.frame) {
        const fr = typeof p.frame === "object" ? p.frame : {};
        frame = new Float32Array(n);
        for (let j = 0; j < n; j++) {
          const y = y0 + j;
          if ((fr.from ?? -Infinity) <= y && y <= (fr.to ?? Infinity)) frame[j] = b[j] * inv;
        }
      }
      if (!mem && !frame && mx < SMALL) {
        for (let j = 0; j < n; j++) other[j] += share[j];
        continue;
      }
      if (first < 0 && !frame) continue;
      layers.push({
        pi,
        id: p.id,
        color: p.color ?? fallbackColor(p.id),
        share,
        member: mem ?? new Uint8Array(n),
        isMember: !!mem,
        first,
        last,
        base: new Float32Array(n),
        frame,
      });
    }
    // 当事者を下に（現れた順）、その上に当事者でない国（現れた順）
    layers.sort((a, b) => Number(b.isMember) - Number(a.isMember) || a.first - b.first || a.pi - b.pi);
    const cum = new Float32Array(n);
    for (const L of layers) {
      L.base.set(cum);
      for (let j = 0; j < n; j++) cum[j] += L.share[j];
    }
    const otherBase = cum.slice();
    const top = new Float32Array(n);
    for (let j = 0; j < n; j++) top[j] = cum[j] + other[j];
    const ms = performance.now() - t0;
    return { key: `${info.stage.key}|${info.anchor ? JSON.stringify(info.anchor) : ""}`, y0, n, total, layers, other, otherBase, top, ms };
  }

  // ---- 描画 ----

  private drawTicks(years: number[]) {
    const d = this.data;
    if (!d) return;
    this.ticksEl.innerHTML = years
      .filter((y) => y >= d.y0 && y < d.y0 + d.n)
      .map((y) => `<i style="left:${(((y - d.y0 + 0.5) / d.n) * 100).toFixed(3)}%"></i>`)
      .join("");
  }

  private draw(reveal: boolean) {
    const d = this.data;
    if (!d) return;
    const W = Math.max(40, Math.round(this.svgWrap.clientWidth));
    const H = Math.max(20, Math.round(this.svgWrap.clientHeight)) || 44;
    this.width = W;
    const N = d.n;
    const X = (j: number) => (j / N) * W;
    const Y = (v: number) => H * (1 - Math.min(v, 1));
    const id = `sb${++this.uid}`;
    const parts: string[] = [];
    parts.push(`<svg xmlns="${SVGNS}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">`);
    parts.push(`<defs>
      <linearGradient id="${id}sh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".38"/><stop offset=".42" stop-color="#fff" stop-opacity=".05"/><stop offset="1" stop-color="#000" stop-opacity=".08"/></linearGradient>
      <pattern id="${id}dt" width="4" height="4" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".7" fill="rgba(43,38,32,.24)"/></pattern>
      <pattern id="${id}ht" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#e2dccf"/><line x1="0" y1="0" x2="0" y2="5" stroke="#c9bfad" stroke-width="2"/></pattern>
      <linearGradient id="${id}gl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".1" stop-color="#fff" stop-opacity="0"/><stop offset=".85" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".08"/></linearGradient>
      <clipPath id="${id}rd"><rect width="${W}" height="${H}" rx="5"/></clipPath>
    </defs>`);
    parts.push(`<g clip-path="url(#${id}rd)">`);
    // 所属なしの地（下地の点描）。所属のある土地がその上に積み重なる
    parts.push(`<rect width="${W}" height="${H}" fill="#f3efe6"/><rect width="${W}" height="${H}" fill="url(#${id}dt)"/>`);
    const sep = `fill="none" stroke="#fbf9f4" stroke-width=".6" stroke-opacity=".9"`;
    for (const L of d.layers) {
      if (L.first < 0) continue;
      const path = stepArea(X, Y, L.base, L.share, L.first, L.last);
      if (L.isMember) {
        // 当事者でない年は淡く：当事者の年だけ別の塗りに分ける
        parts.push(`<path d="${path}" style="fill:${pale(L.color)}"/>`);
        for (const [f, l] of runs(L.member, L.first, L.last)) {
          const p2 = stepArea(X, Y, L.base, L.share, f, l);
          parts.push(`<path d="${p2}" fill="${L.color}"/><path d="${p2}" fill="url(#${id}sh)"/>`);
        }
        parts.push(`<path d="${path}" ${sep}/>`);
      } else parts.push(`<path d="${path}" style="fill:${pale(L.color)}"/>`);
    }
    const [fo, lo] = span(d.other);
    if (fo >= 0) parts.push(`<path d="${stepArea(X, Y, d.otherBase, d.other, fo, lo)}" fill="url(#${id}ht)"/>`);
    // 当事者の王国の外枠（諸侯の土地を含む広さ）：直轄地より 2% 以上広い年が続く所に破線
    for (const L of d.layers) {
      const F = L.frame;
      if (!F || !L.isMember) continue;
      let j = 0;
      while (j < N) {
        while (j < N && !(F[j] > L.share[j] + 0.02)) j++;
        if (j >= N) break;
        let k = j;
        while (k + 1 < N && F[k + 1] > L.share[k + 1] + 0.02) k++;
        if (k - j > 3)
          parts.push(
            `<path d="${lineTop(X, Y, F, j, k)}" fill="none" style="stroke:color-mix(in srgb, ${L.color} 55%, #1c2a44)" stroke-width="1.1" stroke-dasharray="3 2" stroke-linecap="round"/>`,
          );
        j = k + 1;
      }
    }
    parts.push(`<rect width="${W}" height="${H}" fill="url(#${id}gl)" pointer-events="none"/>`);
    parts.push(this.labels(d, X, Y, W));
    parts.push(`</g><rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="4.5" fill="none" stroke="rgba(43,38,32,.2)"/></svg>`);
    this.svgWrap.innerHTML = parts.join("");
    this.setYear(this.year);
    if (reveal && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const svg = this.svgWrap.firstElementChild as SVGElement;
      svg.animate([{ clipPath: "inset(0 100% 0 0 round 5px)" }, { clipPath: "inset(0 0 0 0 round 5px)" }], {
        duration: 900,
        easing: "cubic-bezier(.22, 1, .36, 1)",
      });
    }
  }

  /** 当事者の名前：帯がいちばん厚く、名前が収まる所に */
  private labels(d: BandData, X: (j: number) => number, Y: (v: number) => number, W: number) {
    const { idx } = this.o;
    const pxy = W / d.n;
    const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
    const out: string[] = [];
    const fs = 10.5;
    for (const L of d.layers) {
      if (!L.isMember) continue;
      const p = idx.atlas.polities[L.pi];
      for (const [f, l] of runs(L.member, Math.max(0, L.first), L.last)) {
        // 名前の時期ごとに分ける（宋と南宋など）
        const segs: [number, number][] = [];
        let s = f;
        for (let j = f + 1; j <= l + 1; j++)
          if (j > l || idx.shortName(p, d.y0 + j) !== idx.shortName(p, d.y0 + s)) {
            segs.push([s, j - 1]);
            s = j;
          }
        for (const [a, b] of segs) {
          const name = idx.shortName(p, d.y0 + Math.round((a + b) / 2));
          const tw = [...name].length * fs + 4;
          const wY = Math.ceil(tw / pxy);
          if (b - a + 1 < wY) continue;
          let best = -1;
          let bj = -1;
          const step = Math.max(1, Math.floor(wY / 6));
          for (let j = a; j + wY - 1 <= b; j += 2) {
            let mn = Infinity;
            for (let k = j; k < j + wY; k += step) mn = Math.min(mn, Y(L.base[k]) - Y(L.base[k] + L.share[k]));
            const e = j + wY - 1;
            mn = Math.min(mn, Y(L.base[e]) - Y(L.base[e] + L.share[e]));
            if (mn > best + 0.5) [best, bj] = [mn, j];
          }
          if (best < fs + 3) continue;
          const jc = bj + wY / 2;
          const jk = Math.min(b, Math.round(jc));
          const cx = X(jc);
          const cy = (Y(L.base[jk]) + Y(L.base[jk] + L.share[jk])) / 2;
          const r = { x0: cx - tw / 2, x1: cx + tw / 2, y0: cy - fs / 2, y1: cy + fs / 2 };
          if (placed.some((q) => !(r.x1 < q.x0 || r.x0 > q.x1 || r.y1 < q.y0 || r.y0 > q.y1))) continue;
          placed.push(r);
          out.push(`<text x="${r1(cx)}" y="${r1(cy + fs * 0.36)}" class="sb-lab" font-size="${fs}">${escXml(name)}</text>`);
        }
      }
    }
    return out.join("");
  }

  // ---- 操作 ----

  private yearAt(clientX: number) {
    const d = this.data!;
    const r = this.svgWrap.getBoundingClientRect();
    const j = Math.floor(((clientX - r.left) / r.width) * d.n);
    return d.y0 + Math.max(0, Math.min(d.n - 1, j));
  }

  private bindPointer() {
    const plot = this.host.querySelector<HTMLElement>(".sb-plot")!;
    let drag: { id: number; x: number; moved: boolean } | null = null;
    plot.addEventListener("pointerdown", (e) => {
      if (!this.data || e.button > 0) return;
      drag = { id: e.pointerId, x: e.clientX, moved: false };
      plot.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    plot.addEventListener("pointermove", (e) => {
      if (!this.data) return;
      if (drag && drag.id === e.pointerId) {
        if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
        drag.moved = true;
        this.hideTip();
        this.o.onPick(this.yearAt(e.clientX), false);
        return;
      }
      if (e.pointerType === "mouse") this.showTip(e.clientX, this.yearAt(e.clientX));
    });
    const end = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      const moved = drag.moved;
      drag = null;
      if (e.type === "pointerup" && this.data) this.o.onPick(this.yearAt(e.clientX), !moved);
    };
    plot.addEventListener("pointerup", end);
    plot.addEventListener("pointercancel", end);
    plot.addEventListener("pointerleave", () => this.hideTip());
  }

  private hideTip() {
    this.tip.classList.remove("on");
    this.hoverEl.style.opacity = "0";
  }

  private showTip(clientX: number, year: number) {
    const d = this.data;
    if (!d) return;
    const { idx } = this.o;
    const j = year - d.y0;
    this.hoverEl.style.left = `${(((j + 0.5) / d.n) * 100).toFixed(3)}%`;
    this.hoverEl.style.opacity = "1";
    const rows = d.layers
      .filter((L) => L.share[j] > 0.0005)
      .map((L) => ({ L, v: L.share[j], mem: !!L.member[j] }))
      .sort((a, b) => Number(b.mem) - Number(a.mem) || b.v - a.v);
    const shown = rows.slice(0, 6);
    const p = (L: Layer) => idx.atlas.polities[L.pi];
    let h = `<h4>${year}<small>年</small><span>${escXml(this.info?.stage.name ?? "")}の舞台のうち</span></h4>`;
    for (const r of shown)
      h += `<div class="sb-row${r.mem ? " mem" : ""}"><i style="background:${r.L.color}"></i><span>${escXml(idx.polityName(p(r.L), year))}</span><em>${pctTxt(r.v)}</em></div><div class="sb-bar"><b style="width:${Math.min(100, r.v * 100).toFixed(1)}%;background:${r.L.color}"></b></div>${
        r.mem && r.L.frame && r.L.frame[j] > r.v + 0.02 ? `<div class="sb-row sb-frame"><i></i><span>王国の外枠（諸侯の土地も）</span><em>${pctTxt(r.L.frame[j])}</em></div>` : ""
      }`;
    if (!shown.length) h += `<div class="sb-row"><i></i><span>どの国にも属さない</span><em></em></div>`;
    const extra = rows.length - shown.length;
    const rest = Math.max(0, 1 - d.top[j]);
    const notes = [extra > 0 ? `ほか ${extra} か国` : "", d.other[j] > 0.001 ? `小さな国 ${pctTxt(d.other[j])}` : "", rest > 0.001 ? `所属なし ${pctTxt(rest)}` : ""].filter(Boolean);
    h += `<div class="sb-sum">${notes.length ? notes.join("・") + "<br>" : ""}太字＝当事者（舞台の 30% 以上を持つ国）</div>`;
    this.tip.innerHTML = h;
    this.tip.classList.add("on");
    const pr = this.host.getBoundingClientRect();
    const tw = this.tip.offsetWidth;
    const th = this.tip.offsetHeight;
    const vw = document.documentElement.clientWidth;
    let x = clientX - tw / 2;
    x = Math.max(8, Math.min(vw - tw - 8, x));
    let y = pr.bottom + 10;
    if (y + th > window.innerHeight - 8) y = pr.top - th - 10;
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
}

/** 淡い色（当事者でない国） */
function pale(c: string) {
  return `color-mix(in srgb, ${c} 60%, #fbf9f4)`;
}

function escXml(t: string) {
  return t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function span(a: Float32Array): [number, number] {
  let f = -1;
  let l = -1;
  for (let j = 0; j < a.length; j++)
    if (a[j] > 0) {
      if (f < 0) f = j;
      l = j;
    }
  return [f, l];
}

/** f〜l の中で flag が立っている連続区間 */
function runs(flag: Uint8Array, f: number, l: number): [number, number][] {
  const out: [number, number][] = [];
  let s = -1;
  for (let j = f; j <= l + 1; j++) {
    const v = j <= l && flag[j];
    if (v && s < 0) s = j;
    if (!v && s >= 0) {
      out.push([s, j - 1]);
      s = -1;
    }
  }
  return out;
}

/** 年ごとの階段の面（base〜base+v）。値が変わる所だけ点を打つ */
function stepArea(X: (j: number) => number, Y: (v: number) => number, base: Float32Array, v: Float32Array, f: number, l: number) {
  let d = "";
  let prev = 0;
  for (let j = f; j <= l; j++) {
    const t = base[j] + v[j];
    if (j === f) d += `M${r1(X(j))},${r1(Y(t))}`;
    else if (t !== prev) d += `L${r1(X(j))},${r1(Y(prev))}L${r1(X(j))},${r1(Y(t))}`;
    prev = t;
  }
  d += `L${r1(X(l + 1))},${r1(Y(prev))}`;
  for (let j = l; j >= f; j--) {
    const b = base[j];
    if (j === l) d += `L${r1(X(l + 1))},${r1(Y(b))}`;
    else if (b !== prev) d += `L${r1(X(j + 1))},${r1(Y(prev))}L${r1(X(j + 1))},${r1(Y(b))}`;
    prev = b;
  }
  return d + `L${r1(X(f))},${r1(Y(prev))}Z`;
}

function lineTop(X: (j: number) => number, Y: (v: number) => number, a: Float32Array, f: number, l: number) {
  let d = "";
  let prev = 0;
  for (let j = f; j <= l; j++) {
    const t = a[j];
    if (j === f) d += `M${r1(X(j))},${r1(Y(t))}`;
    else if (t !== prev) d += `L${r1(X(j))},${r1(Y(prev))}L${r1(X(j))},${r1(Y(t))}`;
    prev = t;
  }
  return d + `L${r1(X(l + 1))},${r1(Y(prev))}`;
}
