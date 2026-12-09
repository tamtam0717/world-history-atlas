// キーボードショートカット（一覧は index.html の #help。? キーで表示）
//
// 2文字のもの（NA・SA・AF・AS・OC）は、先頭の文字（N・S・A・O）が単独では何もしないので、待たずに確定できる。
// 先頭の文字を押してから 1 秒以内に次の文字を押すと 2 文字のショートカットになり、
// それ以外のキーを押したときは先頭の文字を忘れて、そのキー本来の動作をする（例：A → C は C の動作）。
//
// C は短く押すと地域を順にめぐり（ヨーロッパ → 北米 → 南米 → アフリカ → アジア → オセアニア）、
// 押し続けると押している間だけ現代の国境に切り替える（C_HOLD_MS より長く押したら押し続けとみなす）。

import type { DistKey } from "./data";
import type { AtlasMap, MapRegion } from "./map";
import type { Search } from "./search";

export interface ShortcutActions {
  map: AtlasMap;
  search: Search;
  stepYear(d: number): void;
  milestone(dir: -1 | 1): void;
  /** 次／前の出来事（重要度を問わない。人物の一生では次／前の立ち寄り先） */
  nextEvent(dir: -1 | 1): void;
  majorEvent(dir: -1 | 1): void;
  edgeYear(which: "first" | "last"): void;
  togglePlay(): void;
  startYearInput(digit: string): void;
  toggleModern(): void;
  /** C を押し続けている間だけ現代の国境と切り替える（on：押し始め、false：離した） */
  holdModern(on: boolean): void;
  /** 地図の英語表記を切り替える（E キー） */
  toggleLang(): void;
  /**
   * 地図の種類を切り替える（P：政治へ、R・L：宗教・言語と政治を切り替え）。revert：長押しを離したので元に戻す。
   * 表示が変わらなかったとき（政治の表示中に P など）は false を返す（長押しを離しても戻さない）
   */
  toggleLayer(layer: LayerKey, revert?: boolean): boolean;
  /** 潮流の年表（スライダーの下の帯）を開く／閉じる */
  toggleBand(): void;
  /** 王朝と君主の年表を開く／閉じる */
  toggleDynasty(): void;
  /** 世界をめぐる流れ（data/flows）の表示を切り替える */
  toggleFlows(): void;
  compare(on: boolean): void;
  focusSelected(): void;
  copyUrl(): void;
  /** 国の選択を解除する。解除するものがなければ false */
  deselect(): boolean;
}

type LayerKey = DistKey | "political";
const COMBOS: Record<string, MapRegion> = { NA: "na", SA: "sa", AF: "af", AS: "as", OC: "oc" };
const PREFIXES = new Set(["N", "S", "A", "O"]);
const PREFIX_HINT: Record<string, string> = {
  N: "N … A で北米",
  S: "S … A で南米",
  A: "A … F でアフリカ／S でアジア",
  O: "O … C でオセアニア",
};
const COMBO_MS = 1000;
/** C の短押しで順にめぐる地域 */
const C_CYCLE: [MapRegion, string][] = [
  ["europe", "ヨーロッパ"],
  ["na", "北米"],
  ["sa", "南米"],
  ["af", "アフリカ"],
  ["as", "アジア"],
  ["oc", "オセアニア"],
];
/** これより長く押したら C は「押している間だけ現代の国境」 */
const C_HOLD_MS = 280;
/** 前の短押しからこれだけ空いたら、めぐりをヨーロッパからやり直す */
const C_CYCLE_RESET_MS = 8000;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** 入力欄（文字を打つもの）にフォーカスがあるか。スライダーやボタンは含めない */
function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false;
  if (t instanceof HTMLTextAreaElement || (t as HTMLElement).isContentEditable) return true;
  if (t instanceof HTMLInputElement) return !["range", "button", "checkbox", "radio", "submit", "reset"].includes(t.type);
  return t instanceof HTMLSelectElement;
}

/** 画面下に小さく出す一言（「URLをコピーしました」など） */
let toastTimer = 0;
export function toast(text: string, ms = 1600) {
  let el = document.querySelector<HTMLElement>("#key-hint");
  if (!el) {
    el = document.createElement("div");
    el.id = "key-hint";
    el.className = "key-hint";
    el.setAttribute("role", "status");
    document.querySelector("#map")?.appendChild(el);
  }
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el!.classList.remove("show"), ms);
}

export function setupShortcuts(a: ShortcutActions) {
  const help = document.querySelector<HTMLElement>("#help")!;
  const toggleHelp = (on = help.hidden) => {
    help.hidden = !on;
  };
  help.querySelector(".help-close")?.addEventListener("click", () => toggleHelp(false));
  document.querySelector("#help-btn")?.addEventListener("click", () => toggleHelp());

  // ---- 2文字のショートカット ----
  let pending = "";
  let pendingAt = 0;
  const clearPending = () => {
    pending = "";
  };

  // ---- C：短押しで地域めぐり、押し続けで現代の国境 ----
  let cDown = false;
  let cHolding = false;
  let cTimer = 0;
  let cycleIdx = -1;
  let cycleAt = -Infinity;
  const cPress = () => {
    if (cDown) return;
    cDown = true;
    cHolding = false;
    clearTimeout(cTimer);
    cTimer = window.setTimeout(() => {
      if (!cDown) return;
      cHolding = true;
      a.holdModern(true);
    }, C_HOLD_MS);
  };
  const cRelease = (tap: boolean) => {
    if (!cDown) return;
    cDown = false;
    clearTimeout(cTimer);
    if (cHolding) {
      cHolding = false;
      a.holdModern(false);
      return;
    }
    if (!tap) return;
    const now = performance.now();
    cycleIdx = now - cycleAt > C_CYCLE_RESET_MS ? 0 : (cycleIdx + 1) % C_CYCLE.length;
    cycleAt = now;
    const [region, name] = C_CYCLE[cycleIdx];
    a.map.flyToRegion(region);
    toast(`${name}（C で次：${C_CYCLE[(cycleIdx + 1) % C_CYCLE.length][1]}）`, 2200);
  };

  // ---- 矢印キーでのパン（一押しで画面の 1/4、Shift で 1/2。押しっぱなしで連続移動） ----
  const held = new Map<string, number>(); // キー → 速さの倍率
  let raf = 0;
  let holdTimer = 0;
  let last = 0;
  const stopPan = () => {
    held.clear();
    cancelAnimationFrame(raf);
    raf = 0;
    clearTimeout(holdTimer);
  };
  const tick = (t: number) => {
    if (!held.size) {
      raf = 0;
      return;
    }
    const dt = Math.min(50, t - last);
    last = t;
    const { width, height } = a.map.viewSize();
    let dx = 0;
    let dy = 0;
    for (const [k, f] of held) {
      dx += ARROWS[k][0] * f;
      dy += ARROWS[k][1] * f;
    }
    // 1 秒に画面の 0.8 倍ほど進む
    const v = (0.8 * dt) / 1000;
    a.map.panBy(dx * width * v, dy * height * v, 0);
    raf = requestAnimationFrame(tick);
  };
  const startLoop = () => {
    if (raf || !held.size) return;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  };

  // ---- 拡大・縮小（押しっぱなしのときは間引く） ----
  let lastZoom = 0;
  const zoom = (f: number, repeat: boolean) => {
    const now = performance.now();
    if (repeat && now - lastZoom < 180) return;
    lastZoom = now;
    a.map.zoomBy(f);
  };

  // P：政治、R：宗教、L：言語（民族）の表示へ切り替え（R・L はもう一度押すと政治に戻る）。
  // 長押し（HOLD_MS 以上）したときは、離すと元の表示に戻す
  const HOLD_MS = 450;
  const LAYER_KEYS: Record<string, LayerKey> = { P: "political", R: "religion", L: "language" };
  const downAt: Record<string, number> = {};
  /** 押したときに表示が変わったか（変わらなければ、離しても戻さない） */
  const changed: Record<string, boolean> = {};
  const endLayerHold = (l: string) => {
    if (downAt[l] && changed[l] && performance.now() - downAt[l] >= HOLD_MS) a.toggleLayer(LAYER_KEYS[l], true);
    downAt[l] = 0;
  };

  let comparing = false;
  const endCompare = () => {
    if (!comparing) return;
    comparing = false;
    a.compare(false);
  };

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || isTyping(e.target)) return;
    const k = e.key;

    if (k === "Escape") {
      clearPending();
      if (!help.hidden) toggleHelp(false);
      else if (a.search.isOpen) a.search.close();
      else if (!a.deselect()) return;
      e.preventDefault();
      return;
    }

    // 矢印キー：修飾キーなし → パン（↑↓ は Shift で大きく）、Shift+←→ → 次／前の出来事、Option(Alt) → 1年（Shift で10年）、Command/Ctrl → ←→ 節目・↑↓ 最初／最後の年
    if (k in ARROWS) {
      clearPending();
      const horiz = k === "ArrowLeft" || k === "ArrowRight";
      const dir = k === "ArrowLeft" ? -1 : 1;
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (!horiz) return;
        a.stepYear(dir * (e.shiftKey ? 10 : 1));
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        if (horiz) a.milestone(dir);
        else a.edgeYear(k === "ArrowUp" ? "first" : "last"); // Mac の「先頭／末尾へ」に合わせる
      } else if (e.shiftKey && horiz && !e.ctrlKey && !e.metaKey) {
        a.nextEvent(dir);
      } else if (!e.ctrlKey && !e.metaKey) {
        const f = e.shiftKey ? 2 : 1;
        if (!held.has(k)) {
          held.set(k, f);
          const { width, height } = a.map.viewSize();
          const [ux, uy] = ARROWS[k];
          a.map.panBy(ux * width * 0.25 * f, uy * height * 0.25 * f, 280);
          clearTimeout(holdTimer);
          holdTimer = window.setTimeout(startLoop, 320);
        } else held.set(k, f);
      } else return;
      e.preventDefault();
      return;
    }

    // ⌘[ / ⌘]（Ctrl+[ / Ctrl+]）：戻る／進む（ブラウザの戻る・進むと同じ履歴）
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === "[" || k === "]")) {
      clearPending();
      if (!e.repeat) {
        if (k === "[") history.back();
        else history.forward();
      }
      e.preventDefault();
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // 記号・数字（キーボード配列の違いを考えて e.key で見る）
    if (k === " " || k === "Spacebar") {
      if (!e.repeat) a.togglePlay();
    } else if (/^[0-9]$/.test(k)) {
      a.startYearInput(k);
    } else if (k === "Home") {
      a.edgeYear("first");
    } else if (k === "End") {
      a.edgeYear("last");
    } else if (k === "[" || k === "]") {
      a.majorEvent(k === "[" ? -1 : 1);
    } else if (k === "?" || (e.code === "Slash" && e.shiftKey)) {
      toggleHelp();
    } else if (k === "+" || k === "=" || k === ";" || k === "^") {
      zoom(1.6, e.repeat);
    } else if (k === "-" || k === "_") {
      zoom(1 / 1.6, e.repeat);
    } else {
      // 英字：配列の違いに備えて e.key を優先し、日本語入力中などで取れなければ物理キー（e.code）で見る
      const letter = /^[a-z]$/i.test(k) ? k.toUpperCase() : (/^Key([A-Z])$/.exec(e.code)?.[1] ?? "");
      if (!letter) return;
      // 2文字の待ち状態は handleLetter の中で扱う
      if (handleLetter(letter, e.repeat)) e.preventDefault();
      return;
    }
    clearPending();
    e.preventDefault();
  });

  /** 英字キー。何もしなかったときは false */
  function handleLetter(l: string, repeat: boolean): boolean {
    const now = performance.now();
    if (pending && now - pendingAt <= COMBO_MS) {
      const combo = COMBOS[pending + l];
      pending = "";
      if (combo) {
        a.map.flyToRegion(combo);
        return true;
      }
    }
    pending = "";
    if (repeat) return l === "B" || l === "C" || l in LAYER_KEYS; // 押しっぱなしの繰り返しは無視（B・P・R・L は押している間の表示なので既定動作だけ止める）
    if (PREFIXES.has(l)) {
      pending = l;
      pendingAt = now;
      toast(PREFIX_HINT[l], COMBO_MS);
      return true;
    }
    switch (l) {
      case "W":
        a.map.flyToRegion("world");
        return true;
      case "E":
        a.toggleLang();
        return true;
      case "C":
        cPress();
        return true;
      case "F":
        a.search.open();
        return true;
      case "M":
        a.toggleModern();
        return true;
      case "B":
        if (!comparing) {
          comparing = true;
          a.compare(true);
        }
        return true;
      case "P":
      case "R":
      case "L":
        if (!downAt[l]) {
          downAt[l] = performance.now();
          changed[l] = a.toggleLayer(LAYER_KEYS[l]);
        }
        return true;
      case "T":
        a.toggleBand();
        return true;
      case "K":
        a.toggleDynasty();
        return true;
      case "J":
        a.toggleFlows();
        return true;
      case "G":
        a.focusSelected();
        return true;
      case "H":
        a.map.setLabels(!a.map.labelsVisible);
        toast(a.map.labelsVisible ? "地名を表示" : "地名を非表示（H で戻す）");
        return true;
      case "U":
        a.copyUrl();
        return true;
    }
    return false;
  }

  document.addEventListener("keyup", (e) => {
    if (e.key in ARROWS) {
      held.delete(e.key);
      if (!held.size) stopPan();
    }
    // Mac では Command を押している間、他のキーの keyup が来ないことがあるので念のため
    if (e.key === "Meta" || e.key === "Alt" || e.key === "Control") stopPan();
    if (e.code === "KeyB" || e.key === "b" || e.key === "B") endCompare();
    if (e.code === "KeyC" || e.key === "c" || e.key === "C") cRelease(true);
    for (const l of Object.keys(LAYER_KEYS)) if (e.code === `Key${l}` || e.key.toUpperCase() === l) endLayerHold(l);
  });
  window.addEventListener("blur", () => {
    stopPan();
    endCompare();
    cRelease(false);
    for (const l of Object.keys(LAYER_KEYS)) endLayerHold(l);
    clearPending();
  });
}
