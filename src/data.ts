// atlas.json（tools/build_data.mjs が生成）の型と、年ごとの問い合わせ

export interface Sourced {
  source?: string | string[];
}

/** データに手で書く画像（Wikimedia Commons のファイル名と説明）。ギャラリーの先頭に出す */
export interface DataImage {
  file: string;
  caption?: string;
}

export interface Illustrated {
  images?: DataImage[];
}

export interface Named {
  from?: number;
  to?: number;
  name: string;
  /** その時期の地図ラベル（省略時は name） */
  short?: string;
  /** その時期の種別（省略時は政体の kind） */
  kind?: string;
  /** その時期の英語表記（英語表記モード。docs/data-format.md の「英語表記」） */
  en?: string;
}

export interface Ruler extends Sourced {
  name: string;
  title?: string;
  from: number;
  to?: number;
  note?: string;
}

export interface Period extends Sourced, Illustrated {
  from: number;
  to?: number;
  text: string;
}

export interface Polity extends Sourced {
  id: string;
  name: string;
  /** 英語表記（英語表記モードの地図ラベル。省略時は日本語） */
  en?: string;
  names?: Named[];
  short?: string;
  color?: string;
  kind?: string;
  /**
   * 帝国・王国の外枠として描く（overlord に使われたとき、帯ではなく外枠）。true なら常に、
   * { from, to } ならその年の間だけ（例：france は 1452 年まで。docs/data-format.md）
   */
  frame?: boolean | { from?: number; to?: number };
  rulers?: Ruler[];
  periods?: Period[];
  note?: string;
}

export interface TimelineEntry extends Sourced {
  from: number;
  owner?: string | null;
  overlord?: string | null;
  /** 確からしさ：certain（省略時）/ uncertain / nominal / occupied / indirect（間接統治。持ち主の色を薄く塗る） */
  certainty?: "certain" | "uncertain" | "nominal" | "occupied" | "indirect";
  cause?: string;
  note?: string;
  /**
   * 地図の副ラベル（任意）。宗主国の色で塗る保護国・植民地などで、元の国・地域の名前を
   * 宗主国の色の中に小さく出すときに使う（例：「チュニジア」）。空文字なら副ラベルを出さない
   */
  label?: string;
}

export interface Region {
  id: string;
  name: string;
  /** 時期による名前（範囲外は name） */
  names?: { from?: number; to?: number; name: string }[];
  timeline: TimelineEntry[];
  /** 地域の中心 [経度, 緯度]（build_data.mjs が計算。パネルで地図に映っている変化を先に並べる） */
  c?: [number, number];
}

export interface HistEvent extends Sourced, Illustrated {
  year: number;
  date?: string;
  title: string;
  text?: string;
  polities?: string[];
  importance?: number;
  /** 出来事の代表点 [経度, 緯度] の列（関係国の首都・領域から build_data.mjs が計算） */
  pts?: [number, number][];
  /** 場所（at / lon・lat）が書いてある出来事。代表点だけで「地図の範囲内」を判定する */
  fixed?: boolean;
  /** 関係国の領土で判定するときに数える範囲（atlas.eventBoxes の番号） */
  bx?: number;
  /** 代表点 pts のそれぞれが入っているピース（atlas のピース番号。海などで見つからなければ -1）。植民地の出来事の判定に使う */
  pp?: number[];
}

// ---- 植民地（data/colonies。docs/data-format.md の「植民地」） ----

/** どの副ラベル（label）のピースをその植民地とみなすか。owner が parent のピースだけ */
export interface ColonyMatch {
  /** 副ラベル（1行目）がこれと同じ */
  labels?: string[];
  /** 副ラベルにこの文字列を含む */
  contains?: string[];
  /** 除く副ラベル（1行目が同じもの） */
  exclude_labels?: string[];
  /** 除く確からしさ（例：indirect で藩王国を除く） */
  exclude_certainty?: string[];
}

export interface Colony extends Sourced, Illustrated {
  id: string;
  name: string;
  names?: Named[];
  /** 本国（宗主国）の政体 ID */
  parent: string;
  /** 種類（植民地・副王領・保護領など。省略時は「〇〇領」） */
  kind?: string;
  from?: number;
  to?: number;
  match: ColonyMatch;
  /** match の regions・iso を build_data.mjs がピース番号（atlas のピース番号、昇順）にしたもの */
  pieces?: number[];
  /** 総督・副王など */
  governors?: Ruler[];
  /** 植民地と本国の背景・状況を踏まえた情勢 */
  periods?: Period[];
  /** この植民地の出来事として扱う政体 ID（独立後の国など） */
  polities?: string[];
  note?: string;
}

// ---- 「〇〇史」（data/histories。docs/data-format.md の「〇〇史」） ----

export interface HistoryMember {
  polity?: string;
  colony?: string;
  from?: number;
  to?: number;
}

export interface History {
  id: string;
  name: string;
  stage: { iso?: string[] };
  /** 舞台のピース（atlas のピース番号、昇順。build_data.mjs が stage の iso・regions から求める） */
  pieces: number[];
  members: HistoryMember[];
  /** add：自動で決めた当事者に足す。replace：当事者を members だけにする */
  mode: "add" | "replace";
  note?: string;
}

/** 人物の索引（atlas.json の people。道筋などの本体は people.json を人物を選んだときに読む。src/people.ts） */
/** 戦役の一覧（「戦役の再生」。軍の道筋の本体は public/data/campaigns.json） */
export interface CampaignIndex {
  id: string;
  name: string;
  en?: string;
  aliases: string[];
  y0: number;
  y1: number;
  /** 率いた人物（data/people の ID。人物のカードに「率いた戦役」を出す） */
  leaders: string[];
  /** 関係する出来事の題（右パネルの出来事に ▶ を出す） */
  events: string[];
  sides: { name: string; color: string }[];
}

export interface PersonIndex {
  id: string;
  name: string;
  /** 別名（検索・出来事の文の中のリンク） */
  aliases: string[];
  en?: string;
  born: number;
  died: number;
  /** 代表的な役割（検索の候補の補足） */
  role: string;
  /** 一生の役割の種類（線の色） */
  kinds: string[];
  /** 出来事の文の中の名前をリンクにしない（同じ名前の別人が多い人物） */
  noText?: boolean;
}

/** [開始年, 所属政体 index, 上位政体 index, 確からしさ index, 地域 index] */
export type PieceState = [number, number, number, number, number];

export interface Sea {
  name: string;
  en?: string;
  kind: "ocean" | "sea" | "gulf" | "strait";
  lon: number;
  lat: number;
}

export interface Milestone {
  year: number;
  title: string;
}

export interface City extends Illustrated {
  id: string;
  name: string;
  /** 英語表記（時期別の名前は names の en） */
  en?: string;
  modern?: string;
  names?: Named[];
  lon: number;
  lat: number;
  founded?: number;
  /** この年の後は表示しない（合併などで消えた都市） */
  until?: number;
  pop?: Record<string, number>;
  capital?: { polity: string; from?: number; to?: number }[];
}

export interface ModernCity {
  name: string;
  /** 英語名（検索用） */
  en?: string;
  lon: number;
  lat: number;
  pop: number;
  capital: boolean;
}

// ---- 宗教（docs/religion-format.md） ----

export interface ReligionKind {
  id: string;
  name: string;
  color: string;
  /** 語族（言語のみ） */
  family?: string;
}

export interface ReligionEntry extends Sourced {
  from: number;
  main: string;
  minor?: string | null;
  /** 世俗化（無宗教・宗教離れ）の割合の目安 0〜1（宗教のみ） */
  secular?: number;
  note?: string;
}

export interface ReligionRegion {
  id: string;
  name: string;
  timeline: ReligionEntry[];
}

/** [開始年, main の index, minor の index（なければ -1）, 宗教の地域 index, 世俗化の割合 0〜1（宗教のみ。なければ省略）] */
export type ReligionState = [number, number, number, number, number?];

export interface Religion {
  kinds: ReligionKind[];
  regions: ReligionRegion[];
  pieceTimelines: ReligionState[][];
}

/** 言語（民族）の分布（docs/language-format.md）。形は宗教と同じ */
export type LanguageKind = ReligionKind;
export type Language = Religion;

/** 分布の主題（宗教・言語）。同じ形のデータを同じ仕組みで描く */
export type DistKey = "religion" | "language";

// ---- 潮流（docs/movements-format.md） ----

export type MovementKind = "thought" | "art" | "religion" | "system";
/** [年, 強さ 0〜1] */
export type CurvePoint = [number, number];

export interface MovementSpread {
  /** 政体（既定では本国 movementHome だけ。占領地は除く） */
  polities: string[];
  regions: string[];
  /** 除く政治の地域（movementRegions のキー） */
  exclude?: string[];
  /** true なら政体の全領域（植民地・占領地を含む） */
  colonies?: boolean;
  center: boolean;
  curve: CurvePoint[];
}

export interface Movement extends Sourced, Illustrated {
  id: string;
  name: string;
  kind: MovementKind;
  curve: CurvePoint[];
  spread: MovementSpread[];
  people?: string[];
  works?: string[];
  events?: string[];
  text?: string;
}

// ---- 世界をめぐる流れ（docs/flows-format.md） ----

export type FlowKind = "goods" | "people" | "forced";

export interface FlowRoute {
  id: string;
  name: string;
  from: number;
  to: number;
  /** その年の量のうち、この航路の割合（数か曲線） */
  share: number | CurvePoint[];
  /** 両方向に流れる（季節風の交易・シルクロード） */
  both?: boolean;
  /** 三角貿易の物の流れなど、細く淡く描く脇の流れ */
  secondary?: boolean;
  /** 陸路（キャラバン）だけの道 */
  land?: boolean;
  km: number;
  /** [経度, 緯度, 経度, 緯度, ...]。経度は日付変更線をまたいでも連続（±180 を超えることがある） */
  path: number[];
}

export interface FlowFigure {
  year: number;
  text: string;
}

export interface FlowSource {
  title: string;
  url?: string;
}

export interface Flow extends Sourced, Illustrated {
  id: string;
  name: string;
  kind: FlowKind;
  movements: string[];
  color: string;
  weight?: number;
  /** 量の曲線（最盛期を 1 とした相対値） */
  volume: CurvePoint[];
  /** 勢いの曲線（省略時は量の変化の速さから求める） */
  momentum?: CurvePoint[];
  unit?: string;
  figures: FlowFigure[];
  text?: string;
  uncertainty?: string;
  sources: FlowSource[];
  routes: FlowRoute[];
}

export interface Atlas {
  range: [number, number];
  certainty: string[];
  pieceIds: string[];
  polities: Polity[];
  regions: Region[];
  pieceTimelines: PieceState[][];
  events: HistEvent[];
  /** 出来事の領土判定の範囲 [西, 南, 東, 北]（古い atlas.json にはない） */
  eventBoxes?: [number, number, number, number][];
  seas: Sea[];
  /** 副ラベル・川・湖の英語表記の辞書（data/labels_en.yaml。古い atlas.json にはない） */
  en?: { labels: Record<string, string>; notes: Record<string, string>; rivers: Record<string, string>; lakes: Record<string, string> };
  milestones: Milestone[];
  cities: City[];
  citiesModern: ModernCity[];
  /** 宗教の分布（古い atlas.json にはない） */
  religion?: Religion;
  /** 言語の分布（古い atlas.json にはない） */
  language?: Language;
  /** 潮流（古い atlas.json にはない） */
  movements?: Movement[];
  /** 潮流の spread で使う政治の地域 → ピース index の一覧 */
  movementRegions?: Record<string, number[]>;
  /** 潮流で使う政体の本国：政体 ID → [開始年|null, 終了年|null（両端を含む）, ピース index の一覧][] */
  movementHome?: Record<string, [number | null, number | null, number[]][]>;
  /** 世界をめぐる流れ（data/flows。古い atlas.json にはない） */
  flows?: Flow[];
  /** 植民地（古い atlas.json にはない） */
  colonies?: Colony[];
  /** 手で書いた「〇〇史」（data/histories。古い atlas.json にはない） */
  histories?: History[];
  /** 「〇〇史」の舞台：政体 ID → 本国の国コード（home_iso の先頭） */
  polityStage?: Record<string, string>;
  /** 首都の国コード：政体 ID → [開始年|null, 終了年|null（両端を含む）, 国コード][]（cities.yaml の capital から） */
  polityCapitalIso?: Record<string, [number | null, number | null, string][]>;
  /** 本国（home_iso）の国コード：政体 ID → [開始年|null, 終了年|null（両端を含む）, 国コード[]][] */
  polityHomeIso?: Record<string, [number | null, number | null, string[]][]>;
  /** 人物の索引（古い atlas.json にはない） */
  people?: PersonIndex[];
  /** 君主名 → 人物："政体ID|君主名" → 人物 ID */
  personRulers?: Record<string, string>;
  campaigns?: CampaignIndex[];
}

export class AtlasIndex {
  readonly polityById = new Map<string, Polity>();
  readonly polityIndex = new Map<string, number>();

  constructor(readonly atlas: Atlas) {
    atlas.polities.forEach((p, i) => {
      this.polityById.set(p.id, p);
      this.polityIndex.set(p.id, i);
    });
  }

  /** その年のピースの状態（データがなければ null） */
  pieceState(piece: number, year: number): PieceState | null {
    return stateAt(this.atlas.pieceTimelines[piece], year);
  }

  /** その年のピースの宗教（データがなければ null） */
  religionState(piece: number, year: number): ReligionState | null {
    return stateAt(this.atlas.religion?.pieceTimelines[piece], year);
  }

  /** 指定した年に始まる宗教分布の変化（宗教の地域の timeline で、その年に始まる2つ目以降の項目） */
  religionChangesIn(year: number): { region: ReligionRegion; prev: ReligionEntry; cur: ReligionEntry }[] {
    const out: { region: ReligionRegion; prev: ReligionEntry; cur: ReligionEntry }[] = [];
    for (const r of this.atlas.religion?.regions ?? []) {
      const i = r.timeline.findIndex((e) => e.from === year);
      if (i > 0) out.push({ region: r, prev: r.timeline[i - 1], cur: r.timeline[i] });
    }
    return out;
  }

  /** 宗教の種類 */
  religionKind(id: string | null | undefined): ReligionKind | undefined {
    return id ? this.atlas.religion?.kinds.find((k) => k.id === id) : undefined;
  }

  /** 宗教の地域の、その年の記述 */
  religionEntry(region: number, year: number): ReligionEntry | null {
    const r = this.atlas.religion?.regions[region];
    let cur: ReligionEntry | null = null;
    for (const e of r?.timeline ?? []) if (e.from <= year) cur = e;
    return cur;
  }

  // ---- 分布（宗教・言語）を共通に扱う ----
  dist(key: DistKey): Religion | undefined {
    return key === "religion" ? this.atlas.religion : this.atlas.language;
  }

  distState(key: DistKey, piece: number, year: number): ReligionState | null {
    return stateAt(this.dist(key)?.pieceTimelines[piece], year);
  }

  distChangesIn(key: DistKey, year: number): { region: ReligionRegion; prev: ReligionEntry; cur: ReligionEntry }[] {
    const out: { region: ReligionRegion; prev: ReligionEntry; cur: ReligionEntry }[] = [];
    for (const r of this.dist(key)?.regions ?? []) {
      const i = r.timeline.findIndex((e) => e.from === year);
      if (i > 0) out.push({ region: r, prev: r.timeline[i - 1], cur: r.timeline[i] });
    }
    return out;
  }

  distKind(key: DistKey, id: string | null | undefined): ReligionKind | undefined {
    return id ? this.dist(key)?.kinds.find((k) => k.id === id) : undefined;
  }

  distEntry(key: DistKey, region: number, year: number): ReligionEntry | null {
    const r = this.dist(key)?.regions[region];
    let cur: ReligionEntry | null = null;
    for (const e of r?.timeline ?? []) if (e.from <= year) cur = e;
    return cur;
  }

  private regionCounts = new Map<string, Int32Array>();
  /** 地域（政治の地域、または分布の地域）を使っているピースの数（まとめ表示で代表の地域を選ぶため） */
  regionPieceCount(kind: "political" | DistKey, region: number): number {
    let c = this.regionCounts.get(kind);
    if (!c) {
      const tls = kind === "political" ? this.atlas.pieceTimelines : (this.dist(kind)?.pieceTimelines ?? []);
      const col = kind === "political" ? 4 : 3;
      const n = kind === "political" ? this.atlas.regions.length : (this.dist(kind)?.regions.length ?? 0);
      c = new Int32Array(n);
      for (const tl of tls) {
        const seen = new Set<number>();
        for (const st of tl) seen.add((st as number[])[col]);
        for (const r of seen) if (r >= 0 && r < n) c[r]++;
      }
      this.regionCounts.set(kind, c);
    }
    return c[region] ?? 0;
  }

  // ---- 潮流 ----
  movement(id: string | null | undefined): Movement | undefined {
    return id ? this.atlas.movements?.find((m) => m.id === id) : undefined;
  }

  /** その年に勢いのある潮流（強い順） */
  movementsAt(year: number): { m: Movement; v: number }[] {
    return (this.atlas.movements ?? [])
      .map((m) => ({ m, v: curveAt(m.curve, year) }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v);
  }

  /** 題名から出来事を探す */
  eventByTitle(title: string): HistEvent | undefined {
    return this.atlas.events.find((e) => e.title === title);
  }

  /** その年に当てはまる names の項目 */
  private nameEntry(p: Polity, year: number): Named | undefined {
    return (p.names ?? []).find((n) => (n.from ?? -Infinity) <= year && year <= (n.to ?? Infinity));
  }

  /** 地域のその年の名前（names に当てはまる項目があればそれ、なければ name） */
  regionName(r: { name: string; names?: { from?: number; to?: number; name: string }[] }, year: number): string {
    return (r.names ?? []).find((n) => (n.from ?? -Infinity) <= year && year <= (n.to ?? Infinity))?.name ?? r.name;
  }

  polityName(p: Polity, year: number): string {
    return this.nameEntry(p, year)?.name ?? p.name;
  }

  /** 地図ラベル。時期別の short → 政体の short → 時期別の name → 政体の name の順 */
  shortName(p: Polity, year: number): string {
    const n = this.nameEntry(p, year);
    return n?.short ?? p.short ?? n?.name ?? p.name;
  }

  /**
   * 英語表記モードの地図ラベル。日本語のラベル（shortName）が空なら空。時期別の名前に en があればそれ、
   * 時期別のラベルが政体の既定と違うのに en がなければ日本語のまま、それ以外は政体の en（なければ日本語）
   */
  shortNameEn(p: Polity, year: number): string {
    const ja = this.shortName(p, year);
    if (!ja) return "";
    const n = this.nameEntry(p, year);
    if (n?.en) return n.en;
    if (ja !== (p.short ?? p.name)) return ja;
    return p.en ?? ja;
  }

  /** 国のカードの英語名（時期別の en → 政体の en。なければ null） */
  polityNameEn(p: Polity, year: number): string | null {
    return this.nameEntry(p, year)?.en ?? p.en ?? null;
  }

  /** 副ラベル（label の1行目）・2行目の英語表記（辞書になければ日本語のまま） */
  labelEn(ja: string): string {
    return this.atlas.en?.labels[ja] ?? ja;
  }
  noteEn(ja: string): string {
    return ja ? (this.atlas.en?.notes[ja] ?? ja) : "";
  }

  kindAt(p: Polity, year: number): string | undefined {
    return this.nameEntry(p, year)?.kind ?? p.kind;
  }

  rulersAt(p: Polity, year: number): Ruler[] {
    return (p.rulers ?? []).filter((r) => r.from <= year && year <= (r.to ?? Infinity));
  }

  periodsAt(p: Polity, year: number): Period[] {
    return (p.periods ?? []).filter((r) => r.from <= year && year <= (r.to ?? Infinity));
  }

  eventsIn(year: number): HistEvent[] {
    return this.atlas.events.filter((e) => e.year === year);
  }

  /** 指定した年に起きた国境の変化（地域の timeline で、その年に始まる項目） */
  borderChangesIn(year: number): BorderChange[] {
    const out: BorderChange[] = [];
    for (const r of this.atlas.regions) {
      const i = r.timeline.findIndex((e) => e.from === year);
      if (i <= 0) continue;
      const prev = r.timeline[i - 1];
      const cur = r.timeline[i];
      if (prev.owner === cur.owner && prev.overlord === cur.overlord) continue;
      out.push({ region: r, prev, cur });
    }
    return out;
  }
}

export interface BorderChange {
  region: Region;
  prev: TimelineEntry;
  cur: TimelineEntry;
}

export function sourcesOf(x: Sourced): string[] {
  if (!x.source) return [];
  return Array.isArray(x.source) ? x.source : [x.source];
}

/** 色が指定されていない政体のための、ID から決まる淡い色 */
export function fallbackColor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 38% 72%)`;
}

/** 都市の、その年の推定人口（推計のある年の間を線形補間。範囲外は端の値） */
const popPoints = new WeakMap<City, [number, number][]>();
export function cityPop(c: City, year: number): number {
  // 人口の推計の点は年の順に並べたものを覚えておく（年を動かすたびに全都市で呼ばれるため）
  let pts = popPoints.get(c);
  if (!pts) {
    pts = Object.entries(c.pop ?? {})
      .map(([y, v]) => [Number(y), v] as [number, number])
      .sort((a, b) => a[0] - b[0]);
    popPoints.set(c, pts);
  }
  if (!pts.length) return 0;
  if (year <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [y1, v1] = pts[i];
    const [y0, v0] = pts[i - 1];
    if (year <= y1) return v0 + ((v1 - v0) * (year - y0)) / (y1 - y0);
  }
  return pts[pts.length - 1][1];
}

/** その年に首都としている政体（あれば） */
export function cityCapitalOf(c: City, year: number): string | null {
  for (const k of c.capital ?? []) {
    if ((k.from ?? -Infinity) <= year && year <= (k.to ?? Infinity)) return k.polity;
  }
  return null;
}

export function cityName(c: City, year: number): string {
  for (const n of c.names ?? []) {
    if ((n.from ?? -Infinity) <= year && year <= (n.to ?? Infinity)) return n.name;
  }
  return c.name;
}

/** 都市の英語表記（時期別の名前に en がなければ日本語のまま） */
export function cityNameEn(c: City, year: number): string {
  for (const n of c.names ?? []) {
    if ((n.from ?? -Infinity) <= year && year <= (n.to ?? Infinity)) return n.en ?? (n.name === c.name ? (c.en ?? c.name) : n.name);
  }
  return c.en ?? c.name;
}

/** 強さの曲線の、その年の値（点の間は線形補間、範囲外は 0） */
export function curveAt(c: CurvePoint[], year: number): number {
  if (!c.length || year < c[0][0] || year > c[c.length - 1][0]) return 0;
  for (let i = 1; i < c.length; i++) {
    const [y1, v1] = c[i];
    const [y0, v0] = c[i - 1];
    if (year <= y1) return y1 === y0 ? v1 : v0 + ((v1 - v0) * (year - y0)) / (y1 - y0);
  }
  return c[c.length - 1][1];
}

/** 曲線の最大値 */
export function curveMax(c: CurvePoint[]): number {
  return c.reduce((m, p) => Math.max(m, p[1]), 0);
}

/** 年の昇順の [開始年, ...] の並びから、その年に有効なものを二分探索で探す */
function stateAt<T extends readonly (number | undefined)[]>(tl: T[] | undefined, year: number): T | null {
  if (!tl || tl.length === 0) return null;
  let lo = 0;
  let hi = tl.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((tl[mid][0] as number) <= year) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans < 0 ? null : tl[ans];
}
