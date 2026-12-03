// 「王朝と君主の年表」（K キー／年表ボタン）：決まった舞台（中国・日本・フランス…）ごとに、歴代の王朝と君主を1枚の帯の図に並べる。
//
// - 横軸は全期間（476–2026）。今の年のまわり（±15〜25 年）だけを虫眼鏡（魚眼）のように広げ、君主の名前が読めるようにする。
//   それ以外の年も縮めて全部見える。年が変わると、今の年の線と虫眼鏡が指数関数のイージングで滑らかに動く。
// - 帯の色は政体の色。帯の中の区切りが君主（rulers）。今の年の君主は光る。本国でない土地（植民地・占領）は斜線。
// - 帯を押すとその国を選ぶ。君主を押すとその即位の年へ。横になぞると年が動く（なぞっている間は虫眼鏡を止め、離すと寄せ直す）。
// - 描くのは canvas 1 枚（行の縦スクロールは、canvas を sticky にして描く位置をずらす）。開いていない間は何もしない。
// - データ（dynasty-data.ts）は初めて開いたときに、行ごとに少しずつ計算する（地図の年の更新には何も足さない）。

import type { AtlasIndex } from "./data";
import { DYNASTY_GROUPS, DYNASTY_STAGES, buildDynasticRows, type DynRow, type DynRun, type DynasticInput, type RulerSeg } from "./dynasty-data";

export interface DynastyDeps {
  idx: AtlasIndex;
  range: [number, number];
  /** 計算に必要なもの（面積・国コード・中心）。初めて開いたときに一度だけ呼ぶ */
  input: () => Omit<DynasticInput, "idx" | "range">;
  onYear: (y: number, nav: "push" | "step") => void;
  onSelect: (polityId: string) => void;
  onToggle?: (open: boolean) => void;
}

const SERIF = '"Hiragino Mincho ProN", "Noto Serif JP", "Yu Mincho", serif';
const SANS = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic UI", "Meiryo", system-ui, sans-serif';
const INK = "#2b2620";
const PAPER = "#fbf9f4";
const ACCENT = "#8a3b2a";

/** 虫眼鏡（魚眼）の写像：年 → x。密度 1 + K·exp(-((y−c)/h)^4) を積分する（0.5 年刻みの累積） */
class Lens {
  private cum: Float64Array;
  private n: number;
  c = NaN;
  h = 20;
  left = 0;
  width = 1;
  private scale = 1;
  constructor(
    private y0: number,
    private y1: number,
  ) {
    this.n = (y1 + 1 - y0) * 2 + 1;
    this.cum = new Float64Array(this.n);
  }
  /** c：虫眼鏡の中心（年の座標。年 y は [y, y+1)）、f：虫眼鏡（±h）に使う幅の割合 */
  update(c: number, h: number, f: number, left: number, width: number) {
    this.c = c;
    this.h = h;
    this.left = left;
    this.width = width;
    const R = this.y1 + 1 - this.y0;
    const K = (f * R) / ((1 - f) * h * 1.8128);
    const cum = this.cum;
    let prev = 0;
    let acc = 0;
    for (let k = 0; k < this.n; k++) {
      const t = this.y0 + k / 2;
      const u = (t - c) / h;
      const d = 1 + K * Math.exp(-(u * u) * (u * u));
      if (k > 0) acc += (prev + d) * 0.25;
      cum[k] = acc;
      prev = d;
    }
    this.scale = width / acc;
  }
  x(y: number): number {
    let t = (y - this.y0) * 2;
    if (t <= 0) return this.left + t * this.scale * 0.5;
    if (t >= this.n - 1) return this.left + this.width + (t - this.n + 1) * this.scale * 0.5;
    const i = Math.floor(t);
    t -= i;
    return this.left + (this.cum[i] + (this.cum[i + 1] - this.cum[i]) * t) * this.scale;
  }
  /** x → 年の座標 */
  inv(px: number): number {
    const v = (px - this.left) / this.scale;
    const cum = this.cum;
    if (v <= 0) return this.y0;
    if (v >= cum[this.n - 1]) return this.y1 + 1;
    let lo = 0;
    let hi = this.n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (cum[m] <= v) lo = m;
      else hi = m;
    }
    const f = (v - cum[lo]) / (cum[hi] - cum[lo] || 1);
    return this.y0 + (lo + f) / 2;
  }
  /** 虫眼鏡の効き（0〜1） */
  weight(y: number) {
    const u = (y - this.c) / this.h;
    return Math.exp(-(u * u) * (u * u));
  }
}

type Hit =
  | { kind: "ruler"; x0: number; x1: number; y0: number; y1: number; run: DynRun; r: RulerSeg; row: DynRow }
  | { kind: "run"; x0: number; x1: number; y0: number; y1: number; run: DynRun; row: DynRow };

interface Layout {
  W: number;
  H: number;
  labelW: number;
  axisH: number;
  rowH: number;
  groupH: number;
  rowTop: number[];
  contentH: number;
  compact: boolean;
}

export class DynastyChart {
  readonly el: HTMLElement;
  private scroller: HTMLElement;
  private canvas: HTMLCanvasElement;
  private spacer: HTMLElement;
  private ctx: CanvasRenderingContext2D;
  private tip: HTMLElement;
  private yearEl: HTMLElement;
  private rows: (DynRow | null)[] = DYNASTY_STAGES.map(() => null);
  private building = false;
  private lens: Lens;
  private year: number;
  private lensC: number;
  private lineC: number;
  private selected: string | null = null;
  private dpr = 1;
  private L: Layout | null = null;
  private raf = 0;
  private last = 0;
  private hits: Hit[] = [];
  private batch = new Batch();
  private textW = new Map<string, number>();
  private hatch: CanvasPattern | null = null;
  private scrubbing = false;
  private drag: { id: number; x: number; y: number; moved: boolean; t: number } | null = null;
  private wheelAcc = 0;
  private hover: Hit | null = null;
  private ro: ResizeObserver;
  isOpen = false;

  constructor(
    host: HTMLElement,
    private d: DynastyDeps,
  ) {
    const [y0, y1] = d.range;
    this.year = y0;
    this.lensC = this.lineC = y0 + 0.5;
    this.lens = new Lens(y0, y1);
    const el = document.createElement("section");
    el.className = "dyn";
    el.id = "dynasty";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "王朝と君主の年表");
    el.innerHTML = `
      <header class="dyn-head">
        <div class="dyn-title">
          <h2>王朝と君主の年表</h2>
          <span class="dyn-range">${y0}–${y1}</span>
        </div>
        <div class="dyn-year" aria-live="polite">
          <button class="dyn-step" data-d="-1" aria-label="1年戻る">‹</button>
          <span class="dyn-y"></span>
          <button class="dyn-step" data-d="1" aria-label="1年進む">›</button>
        </div>
        <ul class="dyn-legend" aria-hidden="true">
          <li><i class="dl-glow"></i>今年の君主</li>
          <li><i class="dl-hatch"></i>他国の支配（植民地・占領）</li>
          <li><i class="dl-split"></i>下段＝並び立つ勢力</li>
          <li class="dl-tip">横になぞる＝年を動かす</li>
        </ul>
        <button class="dyn-close" aria-label="閉じる（K / Esc）" title="閉じる（K / Esc）">×</button>
      </header>
      <div class="dyn-scroll"><canvas class="dyn-canvas"></canvas><div class="dyn-spacer"></div></div>
      <div class="dyn-hint">横になぞると年が動く・帯を押すとその国を選ぶ・君主を押すと即位の年へ</div>
      <div class="dyn-tip" hidden></div>
      <div class="dyn-grain" aria-hidden="true"></div>`;
    host.appendChild(el);
    this.el = el;
    this.scroller = el.querySelector(".dyn-scroll")!;
    this.canvas = el.querySelector("canvas")!;
    this.spacer = el.querySelector(".dyn-spacer")!;
    this.tip = el.querySelector(".dyn-tip")!;
    this.yearEl = el.querySelector(".dyn-y")!;
    this.ctx = this.canvas.getContext("2d")!;
    el.querySelector(".dyn-close")!.addEventListener("click", () => this.close());
    el.querySelectorAll<HTMLButtonElement>(".dyn-step").forEach((b) =>
      b.addEventListener("click", () => d.onYear(this.year + Number(b.dataset.d), "step")),
    );
    this.scroller.addEventListener("scroll", () => this.kick(), { passive: true });
    this.ro = new ResizeObserver(() => {
      if (this.isOpen) {
        this.L = null;
        this.kick();
      }
    });
    this.ro.observe(this.scroller);
    this.bindPointer();
    // 開いている間：←→ で年、Shift で 10 年。Esc で閉じる（地図のショートカットより先に受ける）
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.isOpen || e.defaultPrevented) return;
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA") && (t as HTMLInputElement).type !== "range") return;
        if (e.key === "Escape") {
          this.close();
          e.preventDefault();
        } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey) {
          d.onYear(this.year + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1), "step");
          e.preventDefault();
        } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.metaKey && !e.ctrlKey && !e.altKey) {
          this.scroller.scrollBy({ top: (e.key === "ArrowUp" ? -1 : 1) * (this.L?.rowH ?? 40) * 3, behavior: "smooth" });
          e.preventDefault();
        }
      },
      true,
    );
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.el.hidden = false;
    this.L = null;
    // 開くときは虫眼鏡をすでに今の年に置いておく（開いた瞬間に流れない）
    this.lensC = this.lineC = this.year + 0.5;
    document.body.classList.add("dyn-open");
    requestAnimationFrame(() => this.el.classList.add("show"));
    this.ensureRows();
    this.kick();
    this.d.onToggle?.(true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.classList.remove("show");
    this.el.hidden = true;
    this.tip.hidden = true;
    document.body.classList.remove("dyn-open");
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.d.onToggle?.(false);
  }

  /** 年が変わったとき（閉じている間は値を覚えるだけ） */
  setYear(y: number) {
    if (y === this.year) return;
    this.year = y;
    if (!this.isOpen) {
      this.lensC = this.lineC = y + 0.5;
      return;
    }
    this.kick();
  }

  setSelected(id: string | null) {
    if (id === this.selected) return;
    this.selected = id;
    if (this.isOpen) this.kick();
  }

  // ---- データ ----
  private ensureRows() {
    if (this.building || this.rows.every((r) => r)) return;
    this.building = true;
    const t0 = performance.now();
    let inp: DynasticInput | null = null;
    let k = 0;
    const step = () => {
      if (!inp) inp = { ...this.d.input(), idx: this.d.idx, range: this.d.range };
      else {
        // 1 回に 16ms ほど
        const until = performance.now() + 16;
        while (k < DYNASTY_STAGES.length && performance.now() < until) {
          this.rows[k] = buildDynasticRows(inp, [DYNASTY_STAGES[k]])[0];
          k++;
        }
        this.kick();
      }
      if (k < DYNASTY_STAGES.length) setTimeout(step, 0);
      else {
        this.building = false;
        (window as unknown as { __dynasty: unknown }).__dynasty = { rows: this.rows, ms: performance.now() - t0, chart: this };
      }
    };
    setTimeout(step, 30);
  }

  // ---- 描画 ----
  private kick() {
    if (!this.isOpen || this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private frame(t: number) {
    this.raf = 0;
    if (!this.isOpen) return;
    const dt = Math.min(0.1, Math.max(0, (t - this.last) / 1000));
    this.last = t;
    const target = this.year + 0.5;
    // 虫眼鏡はゆっくり（k=7）、線は速く（k=16）。なぞっている間は虫眼鏡を止める
    const ease = (v: number, to: number, k: number) => {
      const nv = v + (to - v) * (1 - Math.exp(-k * dt));
      return Math.abs(to - nv) < 0.004 ? to : nv;
    };
    if (!this.scrubbing) this.lensC = ease(this.lensC, target, 7);
    this.lineC = ease(this.lineC, target, this.scrubbing ? 30 : 12);
    this.draw();
    const moving = this.lineC !== target || (!this.scrubbing && this.lensC !== target);
    if (moving || this.building) this.raf = requestAnimationFrame((tt) => this.frame(tt));
  }

  private layout(): Layout {
    if (this.L) return this.L;
    const W = this.scroller.clientWidth;
    const H = this.scroller.clientHeight;
    const compact = W < 640;
    const labelW = compact ? 74 : 104;
    const axisH = compact ? 30 : 34;
    const groupH = 8;
    const n = DYNASTY_STAGES.length;
    const avail = H - axisH - groupH * DYNASTY_GROUPS.length - 8;
    // 王朝名・君主・首相（将軍）の 3 段が読める高さ。広い画面では全部の行が入るまで伸ばす
    const rowH = compact ? 42 : Math.max(40, Math.min(52, Math.floor(avail / n)));
    const rowTop: number[] = [];
    let y = axisH + 2;
    let g = "";
    for (const s of DYNASTY_STAGES) {
      if (s.group !== g) {
        g = s.group;
        y += groupH;
      }
      rowTop.push(y);
      y += rowH;
    }
    const contentH = y + 8;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(W * this.dpr);
    this.canvas.height = Math.round(H * this.dpr);
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    this.spacer.style.height = `${Math.max(0, contentH - H)}px`;
    this.L = { W, H, labelW, axisH, rowH, groupH, rowTop, contentH, compact };
    this.makePatterns();
    return this.L;
  }

  private makePatterns() {
    if (this.hatch) return;
    // 紙の粒（決まった乱数）
    const g = document.createElement("canvas");
    g.width = g.height = 96;
    const gc = g.getContext("2d")!;
    const img = gc.createImageData(96, 96);
    let s = 21;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 120 + rnd() * 135;
      img.data[i] = v;
      img.data[i + 1] = v * 0.97;
      img.data[i + 2] = v * 0.9;
      img.data[i + 3] = 255;
    }
    gc.putImageData(img, 0, 0);
    // 紙の粒は CSS の重ね（合成は GPU。毎回の描画では塗らない）
    this.el.querySelector<HTMLElement>(".dyn-grain")!.style.backgroundImage = `url(${g.toDataURL()})`;
    // 斜線（他国の支配）
    const h = document.createElement("canvas");
    h.width = h.height = 8;
    const hc = h.getContext("2d")!;
    hc.strokeStyle = "rgba(43,38,32,0.32)";
    hc.lineWidth = 1.1;
    hc.beginPath();
    hc.moveTo(-2, 10);
    hc.lineTo(10, -2);
    hc.moveTo(-2, 2);
    hc.lineTo(2, -2);
    hc.moveTo(6, 10);
    hc.lineTo(10, 6);
    hc.stroke();
    this.hatch = this.ctx.createPattern(h, "repeat");
  }

  private tw(font: string, s: string) {
    const k = font + "|" + s;
    let w = this.textW.get(k);
    if (w === undefined) {
      this.ctx.font = font;
      w = this.ctx.measureText(s).width;
      this.textW.set(k, w);
    }
    return w;
  }

  /** 幅に収まる最初の候補（どれも収まらなければ、2文字以上残るなら末尾を…にして詰める） */
  private fit(font: string, cands: string[], w: number, trunc = true): string | null {
    for (const c of cands) if (c && this.tw(font, c) <= w) return c;
    const base = cands[cands.length - 1] || cands[0];
    if (!base || !trunc) return null;
    for (let n = base.length - 1; n >= 2; n--) {
      const s = base.slice(0, n) + "…";
      if (this.tw(font, s) <= w) return s;
    }
    return null;
  }

  private draw() {
    const L = this.layout();
    const { ctx, lens } = this;
    const { W, H, labelW, axisH, rowH } = L;
    const padR = L.compact ? 8 : 14;
    const chartW = W - labelW - padR;
    const h = Math.max(11, Math.min(24, chartW / 46));
    const f = L.compact ? 0.56 : 0.46;
    lens.update(this.lensC, h, f, labelW, chartW);
    const X = (y: number) => lens.x(y);
    const scrollTop = this.scroller.scrollTop;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.hits = [];
    this.batch = new Batch();

    this.yearEl.textContent = `${this.year}年`;

    // 紙
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);

    // 虫眼鏡の地（少し明るく、縁に影）
    const lx0 = X(this.lensC - h * 1.25);
    const lx1 = X(this.lensC + h * 1.25);
    const lg = ctx.createLinearGradient(lx0, 0, lx1, 0);
    lg.addColorStop(0, "rgba(255,255,255,0)");
    lg.addColorStop(0.18, "rgba(255,255,255,0.9)");
    lg.addColorStop(0.82, "rgba(255,255,255,0.9)");
    lg.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = lg;
    ctx.fillRect(lx0, axisH, lx1 - lx0, H - axisH);

    // 世紀の線
    ctx.save();
    ctx.beginPath();
    ctx.rect(labelW, axisH, W - labelW, H - axisH);
    ctx.clip();
    const [y0, y1] = this.d.range;
    ctx.lineWidth = 1;
    for (let y = Math.ceil(y0 / 100) * 100; y <= y1 + 1; y += 100) {
      const x = Math.round(X(y)) + 0.5;
      ctx.strokeStyle = y % 500 === 0 ? "rgba(43,38,32,0.10)" : "rgba(43,38,32,0.055)";
      ctx.beginPath();
      ctx.moveTo(x, axisH);
      ctx.lineTo(x, H);
      ctx.stroke();
    }

    // 行
    const glows: { x0: number; x1: number; y0: number; y1: number; r: RulerSeg; run: DynRun; font: string; ty: number }[] = [];
    DYNASTY_STAGES.forEach((def, i) => {
      const top = L.rowTop[i] - scrollTop;
      if (top > H || top + rowH < axisH) return;
      const row = this.rows[i];
      const y0r = top + 2;
      const hh = rowH - 4;
      if (!row) {
        // 計算中：淡い帯が流れる
        const ph = (performance.now() / 1400) % 1;
        const sg = ctx.createLinearGradient(labelW + chartW * (ph - 0.3), 0, labelW + chartW * (ph + 0.3), 0);
        sg.addColorStop(0, "rgba(221,213,198,0.35)");
        sg.addColorStop(0.5, "rgba(221,213,198,0.85)");
        sg.addColorStop(1, "rgba(221,213,198,0.35)");
        ctx.fillStyle = sg;
        roundRect(ctx, labelW, y0r + hh * 0.25, chartW, hh * 0.5, 4);
        ctx.fill();
        return;
      }
      // 2本目の帯がある年の区間で、主な帯を上半分にする
      const split = row.split;
      for (const run of row.lanes[0]) {
        let a = run.from;
        for (const [sf, st] of split) {
          if (st <= a || sf >= run.to) continue;
          if (sf > a) this.drawRun(row, run, a, sf, y0r, hh, false, glows);
          this.drawRun(row, run, Math.max(a, sf), Math.min(run.to, st), y0r, hh * 0.56 - 1, true, glows);
          a = Math.min(run.to, st);
        }
        if (a < run.to) this.drawRun(row, run, a, run.to, y0r, hh, false, glows);
      }
      for (const run of row.lanes[1]) this.drawRun(row, run, run.from, run.to, y0r + hh * 0.56 + 1, hh * 0.44 - 1, true, glows);
      // 帯の光沢：上を明るく、下を少し濃く（続いている帯のまとまりごとに 1 回）
      const gl = ctx.createLinearGradient(0, y0r, 0, y0r + hh);
      gl.addColorStop(0, "rgba(255,255,255,0.4)");
      gl.addColorStop(0.42, "rgba(255,255,255,0.05)");
      gl.addColorStop(1, "rgba(60,40,20,0.13)");
      // 選んでいる国：同じ政体の続いた区間をまとめて縁どる
      if (this.selected) {
        row.lanes.forEach((lane, li) => {
          for (let j = 0; j < lane.length; ) {
            let k = j;
            while (k + 1 < lane.length && lane[k + 1].from === lane[k].to && lane[k + 1].id === lane[j].id) k++;
            if (lane[j].id === this.selected) {
              const sx0 = Math.max(labelW, X(lane[j].from));
              const sx1 = X(lane[k].to);
              const sy = li ? y0r + hh * 0.56 + 1 : y0r;
              const sh = li ? hh * 0.44 - 1 : hh;
              if (sx1 > sx0) {
                this.batch.sel.rect(sx0 + 1, sy + 1, sx1 - sx0 - 2, sh - 2);
                this.batch.hasSel = true;
              }
            }
            j = k + 1;
          }
        });
      }
      const runs = row.lanes[0];
      for (let j = 0; j < runs.length; ) {
        let k = j;
        while (k + 1 < runs.length && runs[k + 1].from === runs[k].to) k++;
        const gx0 = Math.max(labelW, X(runs[j].from));
        const gx1 = X(runs[k].to);
        if (gx1 > gx0) this.batch.gloss.push([gl, gx0, y0r, gx1 - gx0, hh]);
        j = k + 1;
      }
    });
    this.batch.flush(ctx, this.hatch);

    // 虫眼鏡の外を紙の色で少し沈める（中だけが鮮やか）
    const vg = ctx.createLinearGradient(labelW, 0, W, 0);
    const stop = (x: number) => Math.min(1, Math.max(0, (x - labelW) / (W - labelW)));
    const veil = "rgba(244,240,230,0.46)";
    vg.addColorStop(0, veil);
    vg.addColorStop(stop(lx0), veil);
    vg.addColorStop(stop(X(this.lensC - h * 0.85)), "rgba(244,240,230,0)");
    vg.addColorStop(stop(X(this.lensC + h * 0.85)), "rgba(244,240,230,0)");
    vg.addColorStop(stop(lx1), veil);
    vg.addColorStop(1, veil);
    ctx.fillStyle = vg;
    ctx.fillRect(labelW, axisH, W - labelW, H - axisH);

    // 今年の君主：光る
    for (const gl of glows) {
      ctx.save();
      // 光のにじみ：太さを変えた縁を重ねる（shadowBlur は重いので使わない）
      roundRect(ctx, gl.x0 + 0.5, gl.y0 + 0.5, gl.x1 - gl.x0 - 1, gl.y1 - gl.y0 - 1, 3);
      for (const [lw, al] of [
        [9, 0.07],
        [6, 0.12],
        [3.5, 0.22],
      ]) {
        ctx.strokeStyle = `rgba(255,186,52,${al})`;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(255,247,222,0.6)";
      ctx.fill();
      const sh = ctx.createLinearGradient(0, gl.y0, 0, gl.y1);
      sh.addColorStop(0, "rgba(255,255,255,0.75)");
      sh.addColorStop(0.5, "rgba(255,240,200,0.15)");
      sh.addColorStop(1, "rgba(212,150,40,0.18)");
      ctx.fillStyle = sh;
      ctx.fill();
      ctx.strokeStyle = "rgba(176,112,18,0.95)";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
      const txt = this.fit(gl.font, [stripParen(gl.r.name)], gl.x1 - gl.x0 - 6);
      if (txt) {
        ctx.font = gl.font;
        ctx.fillStyle = "#3a2508";
        ctx.textBaseline = "middle";
        ctx.fillText(txt, gl.x0 + 3.5, gl.ty);
      }
    }
    ctx.restore();

    // 行の名前の列（左に固定）
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, axisH, labelW, H - axisH);
    ctx.clip();
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, axisH, labelW, H - axisH);
    const edge = ctx.createLinearGradient(labelW, 0, labelW + 8, 0);
    edge.addColorStop(0, "rgba(43,38,32,0.10)");
    edge.addColorStop(1, "rgba(43,38,32,0)");
    ctx.restore();
    ctx.fillStyle = edge;
    ctx.fillRect(labelW, axisH, 8, H - axisH);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, axisH, W, H - axisH);
    ctx.clip();
    // まとまりの名前：左端に縦書き、細い線で行をくくる
    for (const grp of DYNASTY_GROUPS) {
      const idxs = DYNASTY_STAGES.map((d, i) => (d.group === grp ? i : -1)).filter((i) => i >= 0);
      if (!idxs.length) continue;
      const gy0 = L.rowTop[idxs[0]] - scrollTop + 3;
      const gy1 = L.rowTop[idxs[idxs.length - 1]] - scrollTop + rowH - 3;
      if (gy1 < axisH || gy0 > H) continue;
      ctx.fillStyle = "rgba(138,59,42,0.22)";
      ctx.fillRect(L.compact ? 3 : 5, gy0, 1.5, gy1 - gy0);
      const label = L.compact ? grp.replace("・北アフリカ", "") : grp;
      const fs = L.compact ? 9 : 9.5;
      ctx.font = `600 ${fs}px ${SANS}`;
      ctx.fillStyle = "#9a8f7e";
      ctx.textBaseline = "middle";
      const step = fs + 1.5;
      const total = label.length * step;
      // 見えている範囲の真ん中に（はみ出すときは上から）
      const vy0 = Math.max(gy0, axisH + 4);
      const vy1 = Math.min(gy1, H - 4);
      let cy = (vy0 + vy1) / 2 - total / 2 + step / 2;
      if (total > gy1 - gy0) cy = gy0 + step / 2;
      for (const ch of label) {
        ctx.save();
        ctx.translate(L.compact ? 9 : 12, cy);
        if (ch === "ー" || ch === "・") {
          if (ch === "ー") ctx.rotate(Math.PI / 2);
        }
        const cw = this.tw(ctx.font, ch);
        ctx.fillText(ch, -cw / 2, 0);
        ctx.restore();
        cy += step;
      }
    }
    DYNASTY_STAGES.forEach((def, i) => {
      const top = L.rowTop[i] - scrollTop;
      if (top > H || top + rowH < axisH) return;
      const font = `600 ${L.compact ? 10.5 : 13.5}px ${SERIF}`;
      const name = this.fit(font, [def.label, def.short], labelW - (L.compact ? 19 : 30)) ?? def.short;
      ctx.font = font;
      ctx.fillStyle = INK;
      ctx.textBaseline = "middle";
      ctx.fillText(name, L.compact ? 17 : 22, top + rowH / 2 + 0.5);
    });
    ctx.restore();

    // 今の年の線
    const lx = X(this.lineC);
    ctx.save();
    ctx.beginPath();
    ctx.rect(labelW - 2, axisH, W - labelW + 2, H - axisH);
    ctx.clip();
    const lineG = ctx.createLinearGradient(lx - 5, 0, lx + 5, 0);
    lineG.addColorStop(0, "rgba(138,59,42,0)");
    lineG.addColorStop(0.5, "rgba(138,59,42,0.16)");
    lineG.addColorStop(1, "rgba(138,59,42,0)");
    ctx.fillStyle = lineG;
    ctx.fillRect(lx - 5, axisH, 10, H - axisH);
    ctx.fillStyle = ACCENT;
    ctx.fillRect(lx - 0.75, axisH, 1.5, H - axisH);
    ctx.restore();

    // 年の目盛り（上に固定）
    this.drawAxis(L, padR);

    if (this.hover && !this.drag) this.showTip(this.hover);
  }

  private drawRun(
    row: DynRow,
    run: DynRun,
    a: number,
    b: number,
    top: number,
    hh: number,
    compact: boolean,
    glows: { x0: number; x1: number; y0: number; y1: number; r: RulerSeg; run: DynRun; font: string; ty: number }[],
  ) {
    const { lens } = this;
    const B = this.batch;
    const L = this.L!;
    const x0 = lens.x(a);
    const x1 = lens.x(b);
    if (x1 < L.labelW || x0 > L.W || x1 - x0 < 0.3) return;
    const w = x1 - x0;
    // 帯：政体の色
    B.fill(run.color, x0, top, w, hh);
    if (run.foreign) B.hatch.rect(x0, top, w, hh);
    // 王朝の境目（国名だけが変わったときは淡く）
    if (a === run.from) (run.cont ? B.faint : B.strong).rect(Math.round(x0), top, run.cont ? 1 : 1.5, hh);
    this.hits.push({ kind: "run", x0, x1, y0: top, y1: top + hh, run, row });

    // 君主
    const twoTracks = run.tracks === 2 && !compact;
    const nameH = compact ? 0 : Math.min(15, hh * 0.38);
    const rTop = top + nameH;
    const rH = hh - nameH;
    const trackH = twoTracks ? [rH * 0.56, rH * 0.44] : [rH, 0];
    const rFont = (t: number) => `${t ? 400 : 500} ${t ? (L.compact ? 9.5 : 10) : L.compact ? 10.5 : 11.5}px ${SANS}`;
    let k = 0;
    /** この区間で光る君主の x（下段・上半分では王朝の名前をその外に置く） */
    let gx0 = Infinity;
    let gx1 = -Infinity;
    for (const r of run.rulers) {
      if (compact && r.track === 1) continue;
      const ra = Math.max(a, r.x0);
      const rb = Math.min(b, r.x1);
      if (rb <= ra) continue;
      const rx0 = lens.x(ra);
      const rx1 = lens.x(rb);
      if (rx1 < L.labelW || rx0 > L.W) {
        k++;
        continue;
      }
      const ty0 = compact ? top : rTop + (r.track === 1 ? trackH[0] : 0);
      const th = compact ? hh : trackH[r.track];
      if (rx1 - rx0 >= 6) {
        // 1 人おきに少し濃く、区切りは紙の色の細線（細すぎる所は描かない：虫眼鏡の外が縞だらけにならないように）
        if (k % 2 === 1) B.tone.rect(rx0, ty0, rx1 - rx0, th);
        if (r.x0 > run.from) B.sep.rect(rx0, ty0 + 1, 1, th - 2);
      }
      // 今年の君主：描いている区間（共同統治で後ろへずらした分を含む）に今年が入るもの。1 列に 1 人
      const cur = ra <= this.year && this.year < rb;
      const font = rFont(r.track);
      const ty = ty0 + th / 2 + 0.5;
      if (cur) {
        glows.push({ x0: Math.max(rx0, L.labelW), x1: rx1, y0: ty0, y1: ty0 + th, r, run, font, ty });
        if (compact) [gx0, gx1] = [Math.max(rx0, L.labelW), rx1];
      }
      else if (!compact && rx1 - rx0 > 16) {
        const txt = this.fit(font, [stripParen(r.name)], rx1 - rx0 - 6, lens.weight((ra + rb) / 2) > 0.25);
        if (txt) B.texts.push([font, r.track ? "rgba(43,38,32,0.72)" : "rgba(43,38,32,0.9)", txt, Math.max(rx0, L.labelW) + 3.5, ty]);
      }
      this.hits.push({ kind: "ruler", x0: rx0, x1: rx1, y0: ty0, y1: ty0 + th, run, r, row });
      k++;
    }
    if (twoTracks) B.divider.rect(x0, rTop + trackH[0], w, 1);
    // 王朝の名前（帯の見えている左端に寄せる）
    let vx0 = Math.max(x0, L.labelW);
    let avail = x1 - vx0 - 7;
    if (gx1 > gx0) {
      // 光る君主の左に入らなければ右へ
      const font = `600 ${L.compact ? 10 : 11}px ${SERIF}`;
      const need = Math.min(...[run.name, run.alt ?? run.short, run.short].map((t) => this.tw(font, t)));
      if (gx0 - vx0 - 7 >= need) avail = gx0 - vx0 - 7;
      else {
        vx0 = gx1;
        avail = x1 - vx0 - 7;
      }
    }
    if (avail > 10) {
      const font = compact ? `600 ${L.compact ? 10 : 11}px ${SERIF}` : `600 ${L.compact ? 10.5 : 11.5}px ${SERIF}`;
      const txt = this.fit(font, [run.name, run.alt ?? "", run.short], avail, lens.weight((Math.max(a, lens.inv(vx0)) + b) / 2) > 0.25);
      if (txt) {
        const ty = compact ? top + hh / 2 + 0.5 : top + nameH / 2 + 1.5;
        // 下段は君主の区切りの上に名前を置くので、地の色を敷く
        if (compact) B.labelBg.push([withAlpha(run.color, 0.85), vx0 + 1.5, top + 1, this.tw(font, txt) + 5, hh - 2]);
        B.texts.push([font, INK, txt, vx0 + 4, ty]);
      }
    }

  }

  private drawAxis(L: Layout, padR: number) {
    const { ctx, lens } = this;
    const { W, axisH, labelW } = L;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, axisH);
    ctx.fillStyle = "rgba(43,38,32,0.14)";
    ctx.fillRect(0, axisH - 1, W, 1);
    const [y0, y1] = this.d.range;
    // 虫眼鏡の範囲：目盛りの下に淡い帯（ここだけ 1 年ずつ広がっている）
    {
      const h = lens.h;
      const a0 = lens.x(lens.c - h);
      const a1 = lens.x(lens.c + h);
      const g = ctx.createLinearGradient(a0, 0, a1, 0);
      g.addColorStop(0, "rgba(138,59,42,0)");
      g.addColorStop(0.2, "rgba(138,59,42,0.10)");
      g.addColorStop(0.8, "rgba(138,59,42,0.10)");
      g.addColorStop(1, "rgba(138,59,42,0)");
      ctx.fillStyle = g;
      ctx.fillRect(a0, axisH - 7, a1 - a0, 6);
    }
    const font = `500 ${L.compact ? 10 : 11}px ${SANS}`;
    ctx.font = font;
    ctx.textBaseline = "alphabetic";
    // 大きな刻みから順に、重ならない所だけ置く
    const placed: [number, number][] = [];
    const lineX = lens.x(this.lineC);
    const bubbleW = 52;
    placed.push([lineX - bubbleW / 2 - 4, lineX + bubbleW / 2 + 4]);
    const free = (a: number, b: number) => placed.every(([p, q]) => b < p || a > q);
    for (const step of [500, 100, 50, 10, 5, 1]) {
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
        const x = lens.x(y);
        if (x < labelW + 4 || x > W - padR) continue;
        const s = String(y);
        const tw = this.tw(font, s);
        // その刻みの間隔が文字幅より狭い所（虫眼鏡の外の 601 年など）には置かない
        if (Math.min(lens.x(y + step) - x, x - lens.x(y - step)) < tw + 8) continue;
        const a = x - tw / 2 - 5;
        const b = x + tw / 2 + 5;
        if (!free(a, b)) continue;
        placed.push([a, b]);
        const big = y % 100 === 0;
        ctx.fillStyle = big ? INK : "rgba(43,38,32,0.6)";
        ctx.fillText(s, x - tw / 2, axisH - 11);
        ctx.fillRect(Math.round(x), axisH - (big ? 7 : 5), 1, big ? 6 : 4);
      }
    }
    // 年ごとの細かい刻み（虫眼鏡の中）
    ctx.fillStyle = "rgba(43,38,32,0.28)";
    const ya = Math.max(y0, Math.floor(lens.inv(labelW)));
    const yb = Math.min(y1 + 1, Math.ceil(lens.inv(W)));
    for (let y = ya; y <= yb; y++) {
      const x = lens.x(y);
      if (lens.x(y + 1) - x < 4) continue;
      ctx.fillRect(Math.round(x), axisH - 3, 1, 2);
    }
    // 今の年の札
    const by = 5;
    const bh = axisH - 12;
    ctx.save();
    ctx.shadowColor = "rgba(138,59,42,0.35)";
    ctx.shadowBlur = 8;
    ctx.fillStyle = ACCENT;
    roundRect(ctx, lineX - bubbleW / 2, by, bubbleW, bh, bh / 2);
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(lineX - 4, by + bh);
    ctx.lineTo(lineX + 4, by + bh);
    ctx.lineTo(lineX, by + bh + 4);
    ctx.closePath();
    ctx.fillStyle = ACCENT;
    ctx.fill();
    ctx.font = `700 ${L.compact ? 11.5 : 12.5}px ${SANS}`;
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "middle";
    const s = String(this.year);
    ctx.fillText(s, lineX - this.tw(ctx.font, s) / 2, by + bh / 2 + 0.5);
  }

  // ---- 操作 ----
  private hitAt(x: number, y: number): Hit | null {
    let best: Hit | null = null;
    for (const h of this.hits) {
      if (x < h.x0 || x > h.x1 || y < h.y0 || y > h.y1) continue;
      if (!best || h.kind === "ruler") best = h;
    }
    return best;
  }

  private local(e: PointerEvent | MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private yearAt(x: number) {
    const [y0, y1] = this.d.range;
    return Math.max(y0, Math.min(y1, Math.floor(this.lens.inv(x))));
  }

  private bindPointer() {
    const c = this.canvas;
    c.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const p = this.local(e);
      if (p.x < (this.L?.labelW ?? 0)) return;
      this.drag = { id: e.pointerId, x: p.x, y: p.y, moved: false, t: performance.now() };
      this.tip.hidden = true;
      // 目盛りの上はすぐになぞり始める
      if (p.y < (this.L?.axisH ?? 0)) this.startScrub(e, p.x);
    });
    c.addEventListener("pointermove", (e) => {
      const p = this.local(e);
      const dr = this.drag;
      if (dr && dr.id === e.pointerId) {
        if (!dr.moved && Math.abs(p.x - dr.x) > 6 && Math.abs(p.x - dr.x) > Math.abs(p.y - dr.y)) this.startScrub(e, p.x);
        if (this.scrubbing) {
          this.d.onYear(this.yearAt(p.x), "step");
          e.preventDefault();
        }
        return;
      }
      if (e.pointerType !== "mouse") return;
      const h = this.hitAt(p.x, p.y);
      this.hover = h;
      c.style.cursor = h ? "pointer" : p.y < (this.L?.axisH ?? 0) ? "ew-resize" : "default";
      if (h) this.showTip(h, e);
      else this.tip.hidden = true;
    });
    const end = (e: PointerEvent, cancel: boolean) => {
      const dr = this.drag;
      if (!dr || dr.id !== e.pointerId) return;
      this.drag = null;
      if (this.scrubbing) {
        this.scrubbing = false;
        this.kick();
        return;
      }
      if (cancel || dr.moved || performance.now() - dr.t > 900) return;
      const p = this.local(e);
      const h = this.hitAt(p.x, p.y);
      if (h?.kind === "ruler") {
        // 今の君主を押したら国を選ぶ、それ以外は即位の年へ
        if (h.r.from <= this.year && this.year <= (h.r.to ?? Infinity)) this.d.onSelect(h.run.id);
        else this.d.onYear(Math.max(h.run.from, h.r.from), "push");
      } else if (h?.kind === "run") {
        const y = this.yearAt(p.x);
        if (this.year < h.run.from || this.year >= h.run.to) this.d.onYear(Math.max(h.run.from, Math.min(h.run.to - 1, y)), "push");
        this.d.onSelect(h.run.id);
      } else if (p.y > (this.L?.axisH ?? 0)) this.d.onYear(this.yearAt(p.x), "push");
    };
    c.addEventListener("pointerup", (e) => end(e, false));
    c.addEventListener("pointercancel", (e) => end(e, true));
    c.addEventListener("pointerleave", () => {
      this.hover = null;
      this.tip.hidden = true;
    });
    // 横方向のホイール（トラックパッド）で年を動かす。縦はそのまま行のスクロール
    c.addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) && !e.shiftKey) return;
        e.preventDefault();
        this.wheelAcc += e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const n = Math.trunc(this.wheelAcc / 12);
        if (n) {
          this.wheelAcc -= n * 12;
          this.d.onYear(this.year + n, "step");
        }
      },
      { passive: false },
    );
  }

  private startScrub(e: PointerEvent, x: number) {
    if (!this.drag) return;
    this.drag.moved = true;
    this.scrubbing = true;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* 指が離れた後など */
    }
    this.d.onYear(this.yearAt(x), "step");
  }

  private showTip(h: Hit, e?: PointerEvent) {
    const tip = this.tip;
    const run = h.run;
    const yrs = (f: number, t?: number) => (t == null ? `${f}–` : f === t ? `${f}` : `${f}–${t}`);
    let html: string;
    if (h.kind === "ruler") {
      html = `<b>${esc(h.r.name)}</b>${h.r.title ? `<span>${esc(h.r.title)}</span>` : ""}<em>${yrs(h.r.from, h.r.to)}</em><small>${esc(run.name)}</small>`;
    } else {
      html = `<b>${esc(run.name)}</b><em>${yrs(run.from, run.to - 1)}</em><small>${esc(h.row.def.label)}の土地を最も広く持つ${run.foreign ? "（他国の支配）" : ""}・押すとこの国を選ぶ</small>`;
    }
    if (tip.innerHTML !== html) tip.innerHTML = html;
    tip.hidden = false;
    if (e) {
      const r = this.el.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.min(r.width - tw - 8, x + 14)}px`;
      tip.style.top = `${y + 18}px`;
    }
  }
}

/** 1 回の描画の図形を、同じ塗りごとに Path2D にまとめて最後に描く（帯は数百、君主は数千あるので） */
class Batch {
  private fills = new Map<string, Path2D>();
  hatch = new Path2D();
  tone = new Path2D();
  sep = new Path2D();
  divider = new Path2D();
  strong = new Path2D();
  faint = new Path2D();
  sel = new Path2D();
  hasSel = false;
  gloss: [CanvasGradient, number, number, number, number][] = [];
  labelBg: [string, number, number, number, number][] = [];
  texts: [string, string, string, number, number][] = [];
  fill(color: string, x: number, y: number, w: number, h: number) {
    let p = this.fills.get(color);
    if (!p) this.fills.set(color, (p = new Path2D()));
    p.rect(x, y, w, h);
  }
  flush(ctx: CanvasRenderingContext2D, hatch: CanvasPattern | null) {
    for (const [c, p] of this.fills) {
      ctx.fillStyle = c;
      ctx.fill(p);
    }
    // 帯の光沢：上を明るく、下を少し濃く
    for (const [g, x, y, w, h] of this.gloss) {
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
    }
    if (hatch) {
      ctx.fillStyle = hatch;
      ctx.fill(this.hatch);
    }
    ctx.fillStyle = "rgba(60,40,20,0.07)";
    ctx.fill(this.tone);
    ctx.fillStyle = "rgba(255,253,246,0.75)";
    ctx.fill(this.sep);
    ctx.fillStyle = "rgba(255,253,246,0.55)";
    ctx.fill(this.divider);
    ctx.fillStyle = "rgba(43,38,32,0.28)";
    ctx.fill(this.faint);
    ctx.fillStyle = "rgba(43,38,32,0.75)";
    ctx.fill(this.strong);
    for (const [c, x, y, w, h] of this.labelBg) {
      ctx.fillStyle = c;
      ctx.fillRect(x, y, w, h);
    }
    ctx.textBaseline = "middle";
    let font = "";
    for (const [f, c, t, x, y] of this.texts) {
      if (f !== font) ctx.font = font = f;
      ctx.fillStyle = c;
      ctx.fillText(t, x, y);
    }
    if (this.hasSel) {
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 2;
      ctx.stroke(this.sel);
    }
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 括弧書きを落とす（「明仁（平成の天皇…）」→「明仁」） */
function stripParen(s: string) {
  return s.replace(/[（(][^（）()]*[）)]/g, "").trim() || s;
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** #rrggbb に不透明度を付ける（それ以外の書き方はそのまま） */
function withAlpha(c: string, a: number) {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return c;
  const v = parseInt(m[1], 16);
  return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`;
}
