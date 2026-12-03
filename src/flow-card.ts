// 流れ（data/flows）を押したときのカード。地図の右上（スマホは上端）に浮かぶ。
// 量の曲線を小さなグラフ（今の年に縦線）で見せ、押すとその年へ移る。航路ごとの太さ、数字の目安、関係する潮流、出典。

import { curveMax, type AtlasIndex, type Flow } from "./data";
import { flowMomentum, flowPhase, flowVolume, routeShare } from "./flows";

const KIND_LABEL: Record<string, string> = { goods: "物の流れ", people: "人の流れ", forced: "強いられた人の移動" };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export class FlowCard {
  flow: Flow | null = null;
  private year = 0;

  constructor(
    private el: HTMLElement,
    private idx: AtlasIndex,
    private cb: { onClose(): void; setYear(y: number): void; selectMovement(id: string): void },
  ) {
    el.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest(".close")) {
        this.cb.onClose();
        return;
      }
      const y = t.closest<HTMLElement>("[data-year]");
      if (y) {
        this.cb.setYear(Number(y.dataset.year));
        return;
      }
      const mv = t.closest<HTMLElement>("[data-mv]");
      if (mv) this.cb.selectMovement(mv.dataset.mv!);
    });
    // グラフを押した位置の年へ
    el.addEventListener("pointerdown", (e) => {
      const svg = (e.target as Element).closest?.("svg.fc-spark");
      if (!svg || !this.flow) return;
      const r = svg.getBoundingClientRect();
      const [y0, y1] = this.span();
      const y = Math.round(y0 + ((e.clientX - r.left) / r.width) * (y1 - y0));
      this.cb.setYear(Math.min(y1, Math.max(y0, y)));
    });
  }

  private span(): [number, number] {
    const v = this.flow!.volume;
    const first = Math.min(v[0][0], ...this.flow!.routes.map((r) => r.from));
    const last = Math.max(v[v.length - 1][0], ...this.flow!.routes.map((r) => Math.min(r.to, v[v.length - 1][0])));
    return [first, Math.max(first + 1, last)];
  }

  show(f: Flow | null, year: number) {
    this.flow = f;
    this.year = year;
    this.el.hidden = !f;
    if (f) this.render();
  }

  setYear(year: number) {
    if (!this.flow || year === this.year) return;
    this.year = year;
    this.render();
  }

  private render() {
    const f = this.flow!;
    const y = this.year;
    const v = flowVolume(f, y);
    const m = flowMomentum(f, y);
    const max = curveMax(f.volume) || 1;
    const [y0, y1] = this.span();
    // 量の曲線（面グラフ）。今の年に縦線と点
    const W = 300;
    const H = 46;
    const X = (yr: number) => ((yr - y0) / (y1 - y0)) * W;
    const Y = (val: number) => H - 3 - (val / max) * (H - 8);
    let d = `M${X(f.volume[0][0]).toFixed(1)},${H}`;
    for (const [yr, val] of f.volume) d += `L${X(yr).toFixed(1)},${Y(val).toFixed(1)}`;
    d += `L${X(f.volume[f.volume.length - 1][0]).toFixed(1)},${H}Z`;
    const cx = X(Math.min(y1, Math.max(y0, y)));
    const spark = `<svg class="fc-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="量の移り変わり（押すとその年へ）">
      <defs><linearGradient id="fcg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${f.color}" stop-opacity=".85"/><stop offset="1" stop-color="${f.color}" stop-opacity=".12"/></linearGradient></defs>
      <path d="${d}" fill="url(#fcg)" stroke="${f.color}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
      ${y >= y0 && y <= y1 ? `<line x1="${cx}" x2="${cx}" y1="0" y2="${H}" stroke="#2b2620" stroke-width="1" vector-effect="non-scaling-stroke"/><circle cx="${cx}" cy="${Y(v)}" r="3" fill="#fff" stroke="${f.color}" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ""}
    </svg>
    <div class="fc-axis"><span>${y0}</span><span>${y1}</span></div>`;
    // 勢い：帯の光の流れる速さで見せる（CSS の --dur）
    const dur = (3.2 - 2.4 * m).toFixed(2);
    const routes = f.routes
      .map((r) => ({ r, s: routeShare(r, y) }))
      .filter((x) => x.s > 0 && v > 0)
      .sort((a, b) => b.s - a.s);
    const shareMax = Math.max(0.01, ...routes.map((x) => x.s));
    // 数字の目安：今の年以前で最も近いものを強調
    let cur = -1;
    f.figures.forEach((x, i) => {
      if (x.year <= y) cur = i;
    });
    const mvs = f.movements.map((id) => this.idx.movement(id)).filter((x) => !!x);
    this.el.style.setProperty("--fc", f.color);
    this.el.innerHTML = `
      <div class="card-head">
        <div>
          <h2>${esc(f.name)}</h2>
          <div class="meta">${KIND_LABEL[f.kind] ?? ""}${f.unit ? `・${esc(f.unit)}` : ""}</div>
        </div>
        <button class="close" aria-label="閉じる">×</button>
      </div>
      <div class="card-body">
        <div class="fc-now">
          <span class="fc-year">${y}年</span>
          <span class="fc-phase">${esc(flowPhase(f, y))}</span>
          <span class="fc-flowbar" style="--dur:${dur}s;--v:${Math.max(0.04, v / max).toFixed(3)}" title="帯の長さ＝量、光の速さ＝勢い"><i></i></span>
        </div>
        ${spark}
        ${f.text ? `<p class="fc-text">${esc(f.text)}</p>` : ""}
        ${routes.length ? `<h3>${y}年の主な道</h3><ul class="fc-routes">${routes
          .map(
            (x) => `<li><span class="fc-w" style="--w:${Math.max(0.08, Math.sqrt(x.s / shareMax)).toFixed(3)}${x.r.secondary ? ";--o:.5" : ""}"></span>${esc(x.r.name)}<span class="fc-yr">${x.r.from}–${x.r.to}</span></li>`,
          )
          .join("")}</ul>` : ""}
        ${f.figures.length ? `<h3>数字の目安</h3><ul class="fc-figs">${f.figures
          .map((x, i) => `<li${i === cur ? ' class="cur"' : ""}><button class="yr" data-year="${x.year}">${x.year}</button>${esc(x.text)}</li>`)
          .join("")}</ul>` : ""}
        ${mvs.length ? `<h3>関係する潮流</h3><div class="fc-mvs">${mvs.map((m) => `<button data-mv="${m!.id}">${esc(m!.name)}</button>`).join("")}</div>` : ""}
        ${f.uncertainty ? `<p class="fc-unc">${esc(f.uncertainty)}</p>` : ""}
        ${f.sources.length ? `<h3>出典</h3><ul class="fc-src">${f.sources
          .map((s) => `<li>${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a>` : esc(s.title)}</li>`)
          .join("")}</ul>` : ""}
      </div>`;
  }
}
