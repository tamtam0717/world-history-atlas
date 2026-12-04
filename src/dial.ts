// スマホの「親指のダイヤル」：画面の下端に半分沈んだ大きなダイヤルで年を動かす（PC では使わない。CSS で隠す）。
//
// 操作
// - 回す（左右になぞる）：ゆっくりなら 1 目盛り＝1年。はじくと慣性で回り、強さに応じて 10年・100年単位の年に止まる。
//   慣性は指数関数で減衰する（フレームの間隔によらない）。
// - 節目（« » と同じ節目。国・植民地・〇〇史を選んでいる間はその節目）は赤い目盛り。回している途中で少し引っかかり（戻り止め）、
//   ゆっくり止まりかけたときは節目に吸い付く。
// - 左／右をタップ：1年戻る／進む。左／右を長押し：前／次の節目へ（押し続けると続けて移る）。
// - 年の数字をタップ：年を入力。出来事の行をタップ：パネルを引き上げる。
// - 中央付近を上下になぞったとき（ダイヤルの半径の向き）は、下シートを動かす（sheet.ts の yieldTo で決める）。
//
// 重さへの配慮：地図とパネルの更新（スマホで 1 回 約 260ms）は回している間は間引き、回りが遅くなったとき・止まったときだけ行う。
// ダイヤルと年の数字は毎フレーム描く。更新の予約は 1 つだけで、たまらない。
//
// 年の数字が変わるたびに window へ CustomEvent("dial-tick", { detail: { year, milestone } }) を送る（音の部品が聞く。1 フレームに 1 回まで）。

export interface DialMilestone {
  year: number;
  title: string;
}

export interface DialBand {
  /** 色が変わったか見分けるキー */
  key: string;
  /** range[0] からの年ごとの色（null は塗らない） */
  colors: (string | null)[];
}

export interface DialOptions {
  range: [number, number];
  /** 年を地図・パネルに反映する（main.ts の setYear） */
  apply: (year: number, nav: "step" | "push") => void;
  /** 今の節目の一覧（年の昇順） */
  milestones: () => DialMilestone[];
  /** その年のいちばん重要な出来事の題名 */
  eventTitle: (year: number) => string | null;
  /** 任意。年の節目や出来事より優先して出す一行（戦役の再生中の段階名など） */
  caption?: (year: number) => string | null;
  /** 「〇〇史」の帯（縁に当事者の色） */
  band: () => DialBand | null;
  /** 国を選んでいる間の色（針の色） */
  accent: () => string | null;
  /** ダイヤルに触れたとき（自動再生を止める） */
  onInteract: () => void;
  /** 出来事の行をタップしたとき（パネルを引き上げる） */
  onReveal: () => void;
  /**
   * 左右のタップ（major=false）・長押し（major=true）を、年の代わりに別の区切りで受ける（戦役・人物の再生中）。
   * 受けたら true（ダイヤルは回さない。年は setYear → sync で追いつく）
   */
  step?: (d: -1 | 1, major: boolean) => boolean;
}

type Mode = "idle" | "drag" | "anim";

/** 見えている部分の高さ（CSS px）。これより下は本文（またはシートの下端の先）に隠れる */
const FACE_H = 132;
/** 下へはみ出して描く量（ピークのときに画面の下端まで描く） */
const OVER_H = 72;
/** 縁の上端の y */
const TOP = 12;
/** 戻り止め：節目の前後でダイヤルが止まる幅（年。両側で 2 倍） */
const DETENT_W = 0.45;
/** この速さ（年/秒）より遅いときに地図を更新してよい */
const SLOW = 6;
/** 地図の更新の最小間隔（ms）。1 回の更新にかかった時間の 2 倍とのうち大きい方（回している時間の 2/3 以上は止めない） */
const MIN_APPLY_GAP = 300;
/** この速さ（年/秒）より速く回している間は、出来事の行を出さない */
const FAST_TEXT = 40;
/** 慣性で回るときの最低の速さ（年/秒）。止まりぎわはこの速さで目盛りに入る */
const MIN_SPEED = 4;

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export class YearDial {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private yearEl: HTMLElement;
  private yearNum: HTMLElement;
  private eventEl: HTMLElement;
  private input: HTMLInputElement;
  private hintEl: HTMLElement | null;
  private W = 0;
  private R = 240;
  private dpr = 1;

  // ---- 位置 ----
  /** 「生」の位置（節目ごとに 2*DETENT_W だけ伸ばした軸。F で年に直す） */
  private raw = 0;
  private mode: Mode = "idle";
  private target = 0;
  private tau = 0.15;
  /** 動きの出どころ：user（ダイヤルの操作。止まったら地図に反映）、external（地図側の年に合わせるだけ） */
  private source: "user" | "external" = "external";
  private nav: "step" | "push" = "step";

  // ---- 節目 ----
  private msYears: number[] = [];
  private msSet = new Set<number>();
  private msTitle = new Map<number, string>();
  /** 節目 i の「生」の軸での戻り止めの終わり */
  private msEnd: number[] = [];
  private msRef: DialMilestone[] | null = null;
  private band: DialBand | null = null;

  // ---- 表示の状態 ----
  private yd = 0;
  private speed = 0;
  private shown = NaN;
  private flare = 0;
  private nudge = 0;
  private lastT = 0;
  private raf = 0;
  private wiggle: { t0: number } | null = null;

  // ---- 地図への反映 ----
  private applied: number;
  private lastApplyEnd = 0;
  private lastCost = 0;
  private pending = 0;

  // ---- タッチ ----
  private touch: {
    id: number;
    x0: number;
    y0: number;
    t0: number;
    ang: number;
    rawFinger: number;
    state: "pending" | "rotate" | "abandoned";
    samples: { t: number; r: number }[];
  } | null = null;
  private hold: { side: -1 | 1; t0: number; fired: number } | null = null;
  private holdTimer = 0;

  constructor(
    private el: HTMLElement,
    private opt: DialOptions,
    year: number,
  ) {
    this.canvas = el.querySelector("canvas")!;
    this.ctx = this.canvas.getContext("2d")!;
    this.yearEl = el.querySelector(".dial-year")!;
    this.yearNum = this.yearEl.querySelector("b")!;
    this.eventEl = el.querySelector(".dial-event")!;
    this.input = el.querySelector(".dial-input")!;
    this.hintEl = el.querySelector(".dial-hint");
    this.applied = year;
    this.rebuildMilestones();
    this.raw = this.G(year);
    this.yd = year;

    new ResizeObserver(() => this.resize()).observe(el);
    el.addEventListener("touchstart", (e) => this.onStart(e), { passive: true });
    el.addEventListener("touchmove", (e) => this.onMove(e), { passive: false });
    el.addEventListener("touchend", (e) => this.onEnd(e));
    el.addEventListener("touchcancel", () => this.onCancel());
    // マウス（PC のブラウザを狭くしたとき）でも回せるように
    el.addEventListener("mousedown", (e) => this.onMouseDown(e));
    el.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });

    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.commitInput();
      else if (e.key === "Escape") this.closeInput();
    });
    this.input.addEventListener("blur", () => this.commitInput());
    el.querySelector(".dial-help")?.addEventListener("click", () => this.showHint(true));
  }

  // ======== 公開 ========

  /** 地図側の年（setYear の結果）に合わせる。ダイヤルを操作中は、操作の方を優先する */
  sync(year: number) {
    this.applied = year;
    if (this.touch?.state === "rotate" || (this.mode === "anim" && this.source === "user")) return;
    if (this.mode === "idle" && Math.round(this.yd) === year && Math.abs(this.yd - year) < 0.01) return;
    // 隠れているとき（PC の幅）は回さずに合わせるだけ
    if (!this.el.clientWidth) {
      this.mode = "idle";
      this.raw = this.G(year);
      this.yd = year;
      this.shown = NaN;
      return;
    }
    this.animateTo(year, Math.abs(year - this.yd) > 40 ? 0.2 : 0.12, "external");
  }

  private lastCaption: string | null = null;
  /** caption が変わったかもしれないとき（年は同じでも書き直す） */
  refreshCaption() {
    if (!this.opt.caption) return;
    const cap = this.opt.caption(this.shown);
    if (cap !== this.lastCaption && Number.isFinite(this.shown)) this.writeEvent();
  }

  /** 節目や「〇〇史」の帯が変わったかもしれないとき */
  invalidate() {
    const ms = this.opt.milestones();
    const band = this.opt.band();
    const bandChanged = (band?.key ?? "") !== (this.band?.key ?? "");
    this.band = band;
    if (ms !== this.msRef) {
      const y = this.F(this.raw);
      this.rebuildMilestones();
      this.raw = this.G(y);
      this.shown = NaN; // 出来事の行（節目の題名）を書き直す
    }
    if (bandChanged || this.el.clientWidth) this.kick();
  }

  /** 初めて使う人に、ダイヤルを少し揺らして回せることを見せる */
  intro() {
    let seen = false;
    try {
      seen = localStorage.getItem("dial-hint-v1") === "1";
    } catch {
      /* 使えない環境では毎回出す */
    }
    if (seen) return;
    try {
      localStorage.setItem("dial-hint-v1", "1");
    } catch {
      /* 無視 */
    }
    this.showHint(false);
    if (!reduceMotion()) {
      this.wiggle = { t0: performance.now() + 500 };
      this.kick();
    }
  }

  // ======== 節目と「生」の軸 ========

  private rebuildMilestones() {
    const list = this.opt.milestones();
    this.msRef = list;
    const [a, b] = this.opt.range;
    const ys = [...new Set(list.map((m) => m.year).filter((y) => y >= a && y <= b))].sort((x, y) => x - y);
    this.msYears = ys;
    this.msSet = new Set(ys);
    this.msTitle = new Map(list.map((m) => [m.year, m.title]));
    // 節目 i の戻り止めは「生」の軸で [m_i + 2wi, m_i + 2w(i+1)]
    this.msEnd = ys.map((m, i) => m + 2 * DETENT_W * (i + 1));
  }
  /** 年 → 「生」の位置（節目の年は戻り止めの真ん中） */
  private G(y: number): number {
    const ys = this.msYears;
    let lo = 0;
    let hi = ys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ys[mid] < y) lo = mid + 1;
      else hi = mid;
    }
    // lo = y より前の節目の数
    const exact = lo < ys.length && Math.abs(ys[lo] - y) < 1e-9;
    return y + 2 * DETENT_W * lo + (exact ? DETENT_W : 0);
  }
  /** 「生」の位置 → 年（戻り止めの間は節目の年のまま） */
  private F(r: number): number {
    const e = this.msEnd;
    let lo = 0;
    let hi = e.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (e[mid] <= r) lo = mid + 1;
      else hi = mid;
    }
    // lo = 戻り止めを通り過ぎた節目の数。lo 番目の戻り止めの中なら、その節目
    if (lo < e.length && r > e[lo] - 2 * DETENT_W) return this.msYears[lo];
    return r - 2 * DETENT_W * lo;
  }
  private rawMin() {
    return this.G(this.opt.range[0]);
  }
  private rawMax() {
    return this.G(this.opt.range[1]);
  }

  // ======== 動き ========

  private animateTo(year: number, tau: number, source: "user" | "external", nav: "step" | "push" = "step") {
    const [a, b] = this.opt.range;
    this.target = clamp(Math.round(year), a, b);
    this.tau = reduceMotion() ? Math.min(tau, 0.06) : tau;
    this.source = source;
    this.nav = nav;
    this.mode = "anim";
    this.kick();
  }

  /** 指を離したときの速さ（生の軸で /秒）から、慣性で止まる年を決めて回す */
  private fling(v: number) {
    const yNow = this.F(this.raw);
    const sp = Math.abs(v);
    if (sp < 2.5) {
      // ほぼ止めて離した：近い整数の年（戻り止めの中なら節目）へ
      this.animateTo(Math.round(yNow), 0.1, "user");
      return;
    }
    // はじきの強さで増幅（ゆっくりは 1 年刻み、速いと 10 年・100 年刻みへ）
    const TAU = 0.32;
    const gain = Math.min(10, 1 + Math.pow(sp / 50, 1.6));
    const dist = Math.sign(v) * sp * gain * TAU;
    const ad = Math.abs(dist);
    const step = ad < 20 ? 1 : ad < 160 ? 10 : 100;
    let t = Math.round((yNow + dist) / step) * step;
    if (Math.sign(t - yNow) !== Math.sign(v)) t = (Math.sign(v) > 0 ? Math.ceil(yNow / step) : Math.floor(yNow / step)) * step;
    if (step === 1 && t === Math.round(yNow)) t += Math.sign(v);
    // 止まる先の近くに節目があれば吸い付く（戻り止め）
    if (step <= 10) {
      const near = this.nearestMs(t);
      if (near != null && Math.abs(near - t) <= Math.max(2, step * 0.3) && Math.sign(near - yNow) === Math.sign(v)) t = near;
    }
    const [a, b] = this.opt.range;
    t = clamp(t, a, b);
    // 最初の速さが指の速さに近くなるように時定数を決める（指数関数の減衰：初速 = 距離 / τ）
    const dRaw = Math.abs(this.G(t) - this.raw);
    const tau = clamp(dRaw / Math.max(1, sp * gain), 0.12, 0.4);
    this.animateTo(t, tau, "user");
  }

  private nearestMs(y: number): number | null {
    let best: number | null = null;
    for (const m of this.msYears) if (best == null || Math.abs(m - y) < Math.abs(best - y)) best = m;
    return best;
  }

  private kick() {
    if (!this.raf) {
      this.lastT = performance.now();
      this.raf = requestAnimationFrame((t) => this.frame(t));
    }
  }

  private frame(now: number) {
    this.raf = 0;
    const dt = clamp((now - this.lastT) / 1000, 0.001, 0.05);
    this.lastT = now;
    this.checkHold(now);
    if (this.mode === "anim") {
      const rt = this.G(this.target);
      // 指数関数の減衰（フレームの間隔によらない）。最後だけは最低の速さで進めて、止まりぎわの長い尾を切る
      const rest = rt - this.raw;
      let step = rest * (1 - Math.exp(-dt / this.tau));
      const minStep = MIN_SPEED * dt;
      if (Math.abs(step) < minStep) step = Math.sign(rest) * Math.min(Math.abs(rest), minStep);
      this.raw += step;
      if (Math.abs(rt - this.raw) < 0.004) {
        this.raw = rt;
        this.mode = "idle";
        if (this.source === "user") this.requestApply(true);
      }
    }
    const y = this.F(this.raw);
    // 初めての人向けの揺れ（目盛りだけを揺らす。年の数字・地図は変えない）
    let wig = 0;
    if (this.wiggle && this.mode === "idle") {
      const k = (now - this.wiggle.t0) / 1400;
      if (k >= 1) this.wiggle = null;
      else if (k > 0) wig = Math.sin(k * Math.PI * 2) * 2.4 * Math.sin(k * Math.PI);
    }
    const inst = Math.abs(y - this.yd) / dt;
    this.speed += (inst - this.speed) * (1 - Math.exp(-dt / 0.09));
    const prev = this.yd;
    this.yd = y;
    this.flare *= Math.exp(-dt / 0.35);
    this.nudge *= Math.exp(-dt / 0.07);
    this.updateText(prev);
    if (this.eventStale && this.speed < FAST_TEXT) this.writeEvent();
    this.draw(now, wig);

    // 回している間・回りが止まりかけたときの、間引いた地図の更新
    if (this.source === "user" || this.touch?.state === "rotate") {
      const yi = Math.round(this.yd);
      if (this.mode === "anim") {
        if (yi === this.target && Math.abs(this.yd - this.target) < 0.5) this.requestApply(false);
      } else if (this.touch?.state === "rotate" && yi !== this.applied && this.speed < SLOW) {
        if (now - this.lastApplyEnd >= Math.max(MIN_APPLY_GAP, this.lastCost * 2)) this.requestApply(false);
      }
    }

    const busy =
      this.mode !== "idle" ||
      this.touch?.state === "rotate" ||
      !!this.hold ||
      !!this.wiggle ||
      this.flare > 0.01 ||
      this.nudge > 0.02 ||
      this.speed > 0.05;
    if (busy) this.kick();
  }

  /** 年の数字・出来事の行を書き換え、目盛りを越えたら dial-tick を送る */
  private updateText(prev: number) {
    const yi = Math.round(this.yd);
    if (yi === this.shown) return;
    const before = this.shown;
    this.shown = yi;
    // 越えた目盛りに節目があったか
    let crossedMs = this.msSet.has(yi);
    if (Number.isFinite(before)) {
      const lo = Math.min(before, yi);
      const hi = Math.max(before, yi);
      if (!crossedMs && hi - lo > 1) for (const m of this.msYears) if (m > lo && m < hi) crossedMs = true;
      this.nudge = Math.sign(this.yd - prev) || this.nudge;
      if (this.msSet.has(yi)) this.flare = 1;
      window.dispatchEvent(new CustomEvent("dial-tick", { detail: { year: yi, milestone: crossedMs } }));
    }
    this.yearNum.textContent = String(yi);
    this.el.classList.toggle("on-ms", this.msSet.has(yi));
    this.yearEl.setAttribute("aria-label", `${yi}年（タップで年を入力）`);
    // 速く回している間は出来事の行を消す（読めずにちらつくだけなので）。回りが遅くなったら出す
    if (this.speed < FAST_TEXT) this.writeEvent();
    else if (!this.eventStale) {
      this.eventStale = true;
      this.eventEl.classList.add("fast");
    }
  }

  private eventStale = false;
  private writeEvent() {
    this.eventStale = false;
    const yi = this.shown;
    const cap = this.opt.caption?.(yi) ?? null;
    const isMs = !cap && this.msSet.has(yi);
    const title = cap ?? (isMs ? this.msTitle.get(yi)! : this.opt.eventTitle(yi));
    this.lastCaption = cap;
    this.eventEl.textContent = title ?? "この年の主な出来事はありません";
    this.eventEl.classList.toggle("none", !title);
    this.eventEl.classList.toggle("ms", isMs || !!cap);
    this.eventEl.classList.remove("fast");
  }

  // ======== 地図への反映（間引き・予約は 1 つだけ） ========

  private requestApply(final: boolean) {
    if (this.pending) return;
    // 描いたフレームが画面に出てから重い処理をする
    this.pending = window.setTimeout(() => {
      this.pending = 0;
      const y = this.mode === "anim" && this.source === "user" && final ? this.target : Math.round(this.yd);
      if (y === this.applied) return;
      const t0 = performance.now();
      const nav = this.nav;
      if (final) this.nav = "step";
      this.applied = y;
      this.opt.apply(y, nav);
      const t1 = performance.now();
      this.lastCost = t1 - t0;
      this.lastApplyEnd = t1;
    }, 0);
  }

  // ======== 描画 ========

  private resize() {
    const w = this.el.clientWidth;
    if (!w) return;
    this.W = w;
    this.R = clamp(w * 0.62, 210, 330);
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round((FACE_H + OVER_H) * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${FACE_H + OVER_H}px`;
    this.shown = NaN;
    this.updateText(this.yd);
    this.draw(performance.now());
  }

  /** 1 年あたりの角度（ラジアン）：縁で約 22px */
  private get step() {
    return 22 / this.R;
  }

  private draw(now: number, wig = 0) {
    const { ctx, W, R, dpr } = this;
    if (!W) return;
    const H = FACE_H + OVER_H;
    const cx = W / 2;
    const cy = TOP + R;
    const D = this.step;
    const yd = this.yd + wig;
    const [minY, maxY] = this.opt.range;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // ---- 本体：磁器のような明るい円盤。上の縁に光、下へ向かって少し沈む ----
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.shadowColor = "rgba(60, 42, 24, 0.28)";
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = -1;
    const body = ctx.createLinearGradient(0, TOP, 0, TOP + 150);
    body.addColorStop(0, "#fffdf8");
    body.addColorStop(0.45, "#f6f0e3");
    body.addColorStop(1, "#e6dcc8");
    ctx.fillStyle = body;
    ctx.fill();
    ctx.restore();

    // 目盛りの帯（すこし暗い輪）
    const ringIn = R - 26;
    ctx.beginPath();
    ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
    ctx.arc(cx, cy, ringIn, 0, Math.PI * 2, true);
    const ring = ctx.createRadialGradient(cx, cy, ringIn, cx, cy, R);
    ring.addColorStop(0, "rgba(120, 96, 60, 0.10)");
    ring.addColorStop(0.7, "rgba(120, 96, 60, 0.04)");
    ring.addColorStop(1, "rgba(255, 255, 255, 0.5)");
    ctx.fillStyle = ring;
    ctx.fill();
    // 輪の内側の溝
    ctx.beginPath();
    ctx.arc(cx, cy, ringIn, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(90, 70, 45, 0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, ringIn - 1, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
    ctx.stroke();

    // 見えている年の範囲
    const halfAng = Math.asin(clamp((W / 2 + 24) / R, 0, 1));
    const n = Math.ceil(halfAng / D) + 1;
    const y0 = Math.floor(yd) - n;
    const y1 = Math.ceil(yd) + n;
    const angOf = (y: number) => -Math.PI / 2 + (y - yd) * D;

    // 範囲の外（最初の年より前・最後の年より後）は斜線で「行き止まり」
    for (const [from, to] of [
      [y0 - 1, minY - 0.5],
      [maxY + 0.5, y1 + 1],
    ] as const) {
      if (to <= from) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, R - 1, angOf(from), angOf(to));
      ctx.arc(cx, cy, ringIn, angOf(to), angOf(from), true);
      ctx.fillStyle = "rgba(74, 64, 56, 0.16)";
      ctx.fill();
    }

    // 「〇〇史」の帯：縁に当事者の色
    const band = this.band;
    if (band) {
      ctx.lineWidth = 5;
      ctx.lineCap = "butt";
      let cur: string | null = null;
      let from = 0;
      const flush = (to: number) => {
        if (!cur) return;
        ctx.beginPath();
        ctx.arc(cx, cy, R - 3.5, angOf(from - 0.5), angOf(to - 0.5));
        ctx.strokeStyle = cur;
        ctx.globalAlpha = 0.85;
        ctx.stroke();
        ctx.globalAlpha = 1;
      };
      for (let y = Math.max(minY, y0); y <= Math.min(maxY, y1) + 1; y++) {
        const c = y <= Math.min(maxY, y1) ? (band.colors[y - minY] ?? null) : "#end";
        if (c !== cur) {
          flush(y);
          cur = c === "#end" ? null : c;
          from = y;
        }
      }
    }

    // ---- 目盛り：速く回すほど細かい目盛りが薄れ、10年・100年の目盛りが残る（動きのぼかしの代わり） ----
    const sp = this.speed;
    const f1 = clamp(1 - (sp - 25) / 45, 0, 1);
    const f10 = clamp(1 - (sp - 220) / 260, 0.15, 1);
    const showDecadeLabels = sp < 160;
    ctx.lineCap = "round";
    const rimR = R - 3;
    for (let y = Math.max(minY, y0); y <= Math.min(maxY, y1); y++) {
      const a = angOf(y);
      const c = Math.cos(a);
      const s = Math.sin(a);
      let len: number;
      let wdt: number;
      let al: number;
      if (y % 100 === 0) [len, wdt, al] = [17, 2.2, 0.9];
      else if (y % 50 === 0) [len, wdt, al] = [13, 1.7, 0.75 * f10];
      else if (y % 10 === 0) [len, wdt, al] = [11, 1.5, 0.7 * f10];
      else if (y % 5 === 0) [len, wdt, al] = [7.5, 1.2, 0.55 * f1];
      else [len, wdt, al] = [5, 1, 0.42 * f1];
      if (al > 0.01) {
        ctx.beginPath();
        ctx.moveTo(cx + c * (rimR - (band ? 4 : 0)), cy + s * (rimR - (band ? 4 : 0)));
        ctx.lineTo(cx + c * (rimR - len - (band ? 2 : 0)), cy + s * (rimR - len - (band ? 2 : 0)));
        ctx.strokeStyle = `rgba(43, 38, 32, ${al})`;
        ctx.lineWidth = wdt;
        ctx.stroke();
      }
      // 年の数字（10年ごと。速いときは100年ごと）
      const label = y % 100 === 0 || (showDecadeLabels && y % 10 === 0);
      if (label) {
        const la = y % 100 === 0 ? 0.85 : 0.6 * clamp(1 - (sp - 60) / 100, 0, 1);
        // 左右の ‹ › の印の上には書かない
        const ly = cy + s * (R - 33);
        if (la > 0.02 && ly < FACE_H - 40) {
          ctx.save();
          ctx.translate(cx + c * (R - 33), cy + s * (R - 33));
          ctx.rotate(a + Math.PI / 2);
          ctx.font = `${y % 100 === 0 ? 700 : 500} ${y % 100 === 0 ? 11 : 10}px "Hiragino Mincho ProN", "Noto Serif JP", serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = `rgba(60, 50, 40, ${la})`;
          ctx.fillText(String(y), 0, 0);
          ctx.restore();
        }
      }
    }

    // 節目：赤い目盛りと光る点（速く回しても薄れない）
    const msA = this.msYears;
    if (msA.length) {
      let lo = 0;
      let hi = msA.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (msA[mid] < y0) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < msA.length && msA[i] <= y1; i++) {
        const y = msA[i];
        const a = angOf(y);
        const c = Math.cos(a);
        const s = Math.sin(a);
        const here = Math.abs(y - yd) < 0.5;
        const glow = here ? 0.4 + 0.6 * this.flare : 0;
        ctx.save();
        ctx.shadowColor = "rgba(214, 60, 36, 0.9)";
        ctx.shadowBlur = 4 + glow * 10;
        ctx.beginPath();
        ctx.moveTo(cx + c * (R - 2), cy + s * (R - 2));
        ctx.lineTo(cx + c * (R - 21), cy + s * (R - 21));
        ctx.strokeStyle = "#c2412a";
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx + c * (R - 26), cy + s * (R - 26), 2.4 + glow * 1.2, 0, Math.PI * 2);
        ctx.fillStyle = "#d24a30";
        ctx.fill();
        ctx.restore();
      }
    }

    // ---- 艶：上の縁の光と、左右の端の陰（丸い円盤に見せる） ----
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
    ctx.clip();
    const gloss = ctx.createRadialGradient(cx, TOP - R * 0.15, R * 0.2, cx, TOP + R * 0.1, R * 1.05);
    gloss.addColorStop(0, "rgba(255, 255, 255, 0.35)");
    gloss.addColorStop(0.5, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = gloss;
    ctx.fillRect(0, 0, W, H);
    const side = ctx.createLinearGradient(0, 0, W, 0);
    side.addColorStop(0, "rgba(70, 52, 30, 0.16)");
    side.addColorStop(0.18, "rgba(70, 52, 30, 0)");
    side.addColorStop(0.82, "rgba(70, 52, 30, 0)");
    side.addColorStop(1, "rgba(70, 52, 30, 0.16)");
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    // 縁の線と上の光
    ctx.beginPath();
    ctx.arc(cx, cy, R - 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(74, 58, 40, 0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, R - 1.6, -Math.PI * 0.85, -Math.PI * 0.15);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.stroke();

    // ---- 左右のタップ（±1年）と長押し（節目へ）の印 ----
    const hy = FACE_H - 22;
    for (const sideK of [-1, 1] as const) {
      const hx = sideK < 0 ? Math.max(34, W * 0.13) : Math.min(W - 34, W * 0.87);
      ctx.beginPath();
      ctx.arc(hx, hy, 15, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
      ctx.fill();
      ctx.strokeStyle = "rgba(90, 70, 45, 0.2)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(hx + sideK * -2.5, hy - 5.5);
      ctx.lineTo(hx + sideK * 3, hy);
      ctx.lineTo(hx + sideK * -2.5, hy + 5.5);
      ctx.strokeStyle = "rgba(60, 50, 40, 0.75)";
      ctx.lineWidth = 1.8;
      ctx.lineJoin = "round";
      ctx.stroke();
      // 長押しの進み具合
      if (this.hold && this.hold.side === sideK) {
        const k = clamp((now - this.hold.t0) / 450, 0, 1);
        ctx.beginPath();
        ctx.arc(hx, hy, 17.5, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2);
        ctx.strokeStyle = "#c2412a";
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
    }

    // ---- 針：上の中央。節目では赤く光る。目盛りを越えるたびに小さく揺れる（触感の代わり） ----
    const acc = this.opt.accent();
    const onMs = this.msSet.has(Math.round(yd)) && Math.abs(yd - Math.round(yd)) < 0.2;
    const nx = cx + this.nudge * 1.6;
    ctx.save();
    if (onMs) {
      ctx.shadowColor = "rgba(230, 70, 40, 0.95)";
      ctx.shadowBlur = 6 + 12 * Math.max(this.flare, 0.35);
    } else {
      ctx.shadowColor = "rgba(40, 30, 20, 0.35)";
      ctx.shadowBlur = 3;
    }
    ctx.beginPath();
    ctx.moveTo(nx - 7, 0);
    ctx.lineTo(nx + 7, 0);
    ctx.lineTo(nx + 1.4, TOP + 3);
    ctx.lineTo(nx + 1.4, TOP + 25);
    ctx.lineTo(nx - 1.4, TOP + 25);
    ctx.lineTo(nx - 1.4, TOP + 3);
    ctx.closePath();
    ctx.fillStyle = onMs ? "#d2402a" : (acc ?? "#2b2620");
    ctx.fill();
    if (acc && !onMs) {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(43, 38, 32, 0.8)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  // ======== タッチ ========

  /** 中心からの角度（ラジアン） */
  private angleAt(x: number, y: number) {
    const r = this.el.getBoundingClientRect();
    return Math.atan2(y - (r.top + TOP + this.R), x - (r.left + this.W / 2));
  }

  /**
   * ダイヤルの上で始まったなぞりを、ダイヤル（円周の向き）とシート（半径の向き）のどちらが取るか。
   * sheet.ts もこれを使うので、両方が同じ答えを出す。true ならダイヤルが取る
   */
  claims(x0: number, y0: number, dx: number, dy: number): boolean {
    const r = this.el.getBoundingClientRect();
    const ux = x0 - (r.left + this.W / 2);
    const uy = y0 - (r.top + TOP + this.R);
    const len = Math.hypot(ux, uy) || 1;
    const radial = Math.abs((dx * ux + dy * uy) / len);
    const tangential = Math.abs((dx * uy - dy * ux) / len);
    return tangential * 1.25 >= radial;
  }

  private isControl(t: EventTarget | null) {
    return !!(t as Element | null)?.closest?.("button, input");
  }

  private onStart(e: TouchEvent) {
    if (e.touches.length !== 1 || this.isControl(e.target) || !this.input.hidden) {
      this.onCancel();
      return;
    }
    const t = e.touches[0];
    this.opt.onInteract();
    this.hideHint();
    this.wiggle = null;
    this.nav = "step";
    // 慣性で回っていたら、つかんで止める
    const grabbed = this.mode === "anim" && this.source === "user";
    if (this.mode === "anim") this.mode = "idle";
    this.raw = this.G(this.F(this.raw)); // 戻り止めの中ならその真ん中から
    this.touch = {
      id: t.identifier,
      x0: t.clientX,
      y0: t.clientY,
      t0: performance.now(),
      ang: this.angleAt(t.clientX, t.clientY),
      rawFinger: this.raw,
      state: "pending",
      samples: [{ t: performance.now(), r: this.raw }],
    };
    if (grabbed) {
      // 回っていたのをつかんだときは、離したら近い年へ
      this.touch.state = "rotate";
    }
    // 左右の長押し：節目へ
    const side = this.sideAt(t.clientX);
    if (side && !grabbed) {
      const t0 = performance.now() + 120; // 少し待ってから進み具合を描き始める
      this.hold = { side, t0, fired: 0 };
      clearTimeout(this.holdTimer);
      this.holdTimer = window.setTimeout(() => this.kick(), 120);
      this.kick();
    }
  }

  private sideAt(x: number): -1 | 1 | 0 {
    const r = this.el.getBoundingClientRect();
    const k = (x - r.left) / r.width;
    return k < 0.24 ? -1 : k > 0.76 ? 1 : 0;
  }

  private onMove(e: TouchEvent) {
    const d = this.touch;
    if (!d || d.state === "abandoned") return;
    const t = [...e.touches].find((x) => x.identifier === d.id);
    if (!t) return;
    if (d.state === "pending") {
      const dx = t.clientX - d.x0;
      const dy = t.clientY - d.y0;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
      this.hold = null;
      if (!this.claims(d.x0, d.y0, dx, dy)) {
        // 半径の向き（上下）：シートに任せる
        d.state = "abandoned";
        return;
      }
      d.state = "rotate";
      d.ang = this.angleAt(t.clientX, t.clientY);
    }
    e.preventDefault();
    const a = this.angleAt(t.clientX, t.clientY);
    let da = a - d.ang;
    if (da > Math.PI) da -= Math.PI * 2;
    if (da < -Math.PI) da += Math.PI * 2;
    d.ang = a;
    // 指が時計回り → 目盛りが指についてくる → 年は戻る
    d.rawFinger -= da / this.step;
    // 範囲の端ではゴムのように抵抗する
    const lo = this.rawMin();
    const hi = this.rawMax();
    const rf = d.rawFinger;
    this.raw = rf < lo ? lo - Math.min(3, (lo - rf) * 0.3) : rf > hi ? hi + Math.min(3, (rf - hi) * 0.3) : rf;
    const now = performance.now();
    d.samples.push({ t: now, r: d.rawFinger });
    while (d.samples.length > 2 && now - d.samples[0].t > 160) d.samples.shift();
    this.source = "user";
    this.kick();
  }

  private onEnd(e: TouchEvent) {
    const d = this.touch;
    if (!d) return;
    if ([...e.touches].some((x) => x.identifier === d.id)) return;
    this.touch = null;
    const hold = this.hold;
    this.hold = null;
    clearTimeout(this.holdTimer);
    if (d.state === "abandoned") return;
    if (d.state === "rotate") {
      // 離す直前 120ms の速さ（離す前に 90ms 以上指を止めていたら 0）
      const now = performance.now();
      const s = d.samples.filter((x) => now - x.t <= 120);
      let v = 0;
      if (s.length >= 2 && now - s[s.length - 1].t < 90) {
        const a = s[0];
        const b = s[s.length - 1];
        v = (b.r - a.r) / Math.max(0.016, (b.t - a.t) / 1000);
      }
      const lo = this.rawMin();
      const hi = this.rawMax();
      if (this.raw < lo || this.raw > hi) this.animateTo(this.raw < lo ? this.opt.range[0] : this.opt.range[1], 0.12, "user");
      else this.fling(v);
      return;
    }
    // ---- タップ ----
    if (hold?.fired) return; // 長押しで節目へ移ったあと
    const ct = e.changedTouches[0];
    const x = ct?.clientX ?? d.x0;
    const y = ct?.clientY ?? d.y0;
    if (performance.now() - d.t0 > 600) return;
    const side = this.sideAt(x);
    if (side) {
      this.stepBy(side);
      return;
    }
    const r = this.el.getBoundingClientRect();
    if (y - r.top < FACE_H - 32) this.openInput();
    else this.opt.onReveal();
  }

  private onCancel() {
    this.touch = null;
    this.hold = null;
    clearTimeout(this.holdTimer);
  }

  /** ±1年（続けて押したときは、動いている先から数える） */
  private stepBy(d: number) {
    if (this.opt.step?.(d < 0 ? -1 : 1, false)) return;
    const base = this.mode === "anim" && this.source === "user" ? this.target : Math.round(this.F(this.raw));
    this.animateTo(base + d, 0.09, "user");
  }

  /** 前／次の節目へ */
  private jumpMs(d: -1 | 1) {
    if (this.opt.step?.(d, true)) return true;
    const base = this.mode === "anim" && this.source === "user" ? this.target : Math.round(this.F(this.raw));
    const ys = this.msYears;
    const m = d > 0 ? ys.find((y) => y > base) : [...ys].reverse().find((y) => y < base);
    if (m == null) return false;
    this.animateTo(m, clamp(Math.abs(m - base) / 400, 0.12, 0.24), "user", "push");
    return true;
  }

  /** 長押しの進み具合を見て、節目へ移る（frame から呼ぶ） */
  private checkHold(now: number) {
    const h = this.hold;
    if (!h || this.touch?.state !== "pending") return;
    if (now - h.t0 >= 450) {
      this.jumpMs(h.side);
      h.fired++;
      // 押し続けると 0.55 秒ごとに次の節目へ
      h.t0 = now + 100;
    }
  }

  // マウス：左右のドラッグで回す（PC で狭い窓にしたとき用）
  private onMouseDown(e: MouseEvent) {
    if (this.isControl(e.target) || e.button !== 0) return;
    e.preventDefault();
    this.opt.onInteract();
    const x0 = e.clientX;
    let ang = this.angleAt(e.clientX, e.clientY);
    let rf = this.G(this.F(this.raw));
    if (this.mode === "anim") this.mode = "idle";
    let moved = false;
    const samples: { t: number; r: number }[] = [];
    const move = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return;
      moved = true;
      const a = this.angleAt(ev.clientX, ev.clientY);
      let da = a - ang;
      if (da > Math.PI) da -= Math.PI * 2;
      if (da < -Math.PI) da += Math.PI * 2;
      ang = a;
      rf -= da / this.step;
      this.raw = clamp(rf, this.rawMin(), this.rawMax());
      samples.push({ t: performance.now(), r: rf });
      this.source = "user";
      this.kick();
    };
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (!moved) {
        const side = this.sideAt(ev.clientX);
        if (side) this.stepBy(side);
        else if (ev.clientY - this.el.getBoundingClientRect().top < FACE_H - 32) this.openInput();
        else this.opt.onReveal();
        return;
      }
      const now = performance.now();
      const s = samples.filter((x) => now - x.t <= 100);
      const v = s.length >= 2 ? (s[s.length - 1].r - s[0].r) / Math.max(0.016, (s[s.length - 1].t - s[0].t) / 1000) : 0;
      this.fling(v);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(d) < 1) return;
    this.stepBy(Math.sign(d));
  }

  // ======== 年の入力 ========

  private openInput() {
    this.input.hidden = false;
    this.input.value = String(Math.round(this.yd));
    this.el.classList.add("typing");
    this.input.focus();
    this.input.select();
  }
  private commitInput() {
    if (this.input.hidden) return;
    const v = Number(this.input.value);
    this.closeInput();
    if (this.input.value.trim() !== "" && Number.isFinite(v)) {
      const [a, b] = this.opt.range;
      this.animateTo(clamp(Math.round(v), a, b), Math.abs(v - this.yd) > 40 ? 0.2 : 0.12, "user", "push");
    }
  }
  private closeInput() {
    if (this.input.hidden) return;
    this.input.hidden = true;
    this.el.classList.remove("typing");
    this.input.blur();
  }

  // ======== 使い方の説明 ========

  private hintTimer = 0;
  private showHint(manual: boolean) {
    if (!this.hintEl) return;
    this.hintEl.hidden = false;
    requestAnimationFrame(() => this.hintEl?.classList.add("show"));
    clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hideHint(), manual ? 9000 : 7000);
  }
  private hideHint() {
    const h = this.hintEl;
    if (!h || h.hidden) return;
    h.classList.remove("show");
    clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => (h.hidden = true), 250);
  }
}
