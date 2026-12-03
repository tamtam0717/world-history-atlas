// 「時代の音」のスイッチ（スピーカーのボタン・V キー）と、地図の動きに合わせた地域の切り替え。
//
// - 既定はオン（基本は流しっぱなし）。ブラウザは自動再生を止めるので、最初のタップ・クリック・キーで鳴り始める。
// - オン／オフは localStorage に覚える（使えないときはその場だけ）。
// - 音源（engine.ts とその楽器・曲）は、鳴らすときに初めて読み込む（最初の表示を重くしない）。
// - 地図を動かし終えて（moveend）から少し待ち、中心の文化圏が変わっていたらクロスフェードする（行ったり来たりでばたつかない）。
// - 'dial-tick'（detail: { year, milestone }）のイベントで目盛りの音を鳴らす（スマホの年のダイヤル用）。

import type { Atlas } from "../data";
import type { MusicEngine } from "./engine";

type EngineModule = typeof import("./engine");

const KEY = "wha.sound";
const SETTLE_MS = 1100;

export interface AudioHost {
  atlas: Atlas;
  year(): number;
  view(): { lon: number; lat: number };
  onMoveEnd(cb: () => void): void;
  /** ボタンを置く要素（地図） */
  mount: HTMLElement;
  toast(text: string): void;
}

function load(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}
function save(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    /* 保存できなくてもその場では動く */
  }
}

const ICON_ON = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M3 7.5h3l4-3.5v12l-4-3.5H3z" fill="currentColor"/><path d="M13 7a4 4 0 0 1 0 6M15.2 4.8a7 7 0 0 1 0 10.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const ICON_OFF = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M3 7.5h3l4-3.5v12l-4-3.5H3z" fill="currentColor"/><path d="M13 7.5l5 5M18 7.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;

export function setupAudio(host: AudioHost) {
  let on = load();
  let ctx: AudioContext | null = null;
  let engine: MusicEngine | null = null;
  let mod: EngineModule | null = null;
  let loading = false;
  let settle = 0;
  let regionName = "";
  /** この画面で鳴らし始めたか（オンでも、最初の操作の前はまだ鳴っていない） */
  let started = false;

  const btn = document.createElement("button");
  btn.id = "sound-btn";
  btn.className = "sound-btn";
  host.mount.appendChild(btn);
  const paint = () => {
    btn.innerHTML = on ? ICON_ON : ICON_OFF;
    btn.classList.toggle("on", on);
    btn.classList.toggle("playing", on && started);
    btn.setAttribute("aria-pressed", String(on));
    const what = regionName ? `（いま：${regionName}の音楽）` : "";
    const label = on ? `時代の音：オン${what}。押すと消す（V）` : "時代の音：オフ。押すと流す（V）";
    btn.setAttribute("aria-label", label);
    btn.title = label;
  };
  paint();

  /** 鳴らし始める（ユーザーの操作の中で呼ぶ：AudioContext の作成・再開はその場でないと許されない） */
  const unlock = () => {
    if (!on) return;
    started = true;
    if (!ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return void (started = false);
      try {
        ctx = new AC({ latencyHint: "playback" });
      } catch {
        started = false;
        return;
      }
      // iOS の Safari：操作の中で無音を 1 つ鳴らすと、その後も鳴らせる
      const b = ctx.createBuffer(1, 1, 22050);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      s.start(0);
    }
    if (ctx.state !== "running") void ctx.resume().then(paint);
    if (engine) {
      engine.fadeMaster(true);
      engine.start();
      paint();
      return;
    }
    paint();
    if (loading) return;
    loading = true;
    void import("./engine").then((m) => {
      loading = false;
      if (!ctx) return;
      mod = m;
      engine = new m.MusicEngine(ctx, { atlas: host.atlas, year: host.year });
      follow();
      if (on) {
        engine.fadeMaster(true);
        engine.start();
      }
      paint();
    });
  };

  const gesture = (e: Event) => {
    // スピーカーのボタンと V キーは、それぞれの処理（toggle）にまかせる
    if (e.target instanceof Node && btn.contains(e.target)) return;
    if (e instanceof KeyboardEvent && (e.code === "KeyV" || e.key === "v" || e.key === "V")) return;
    // iOS の Safari は pointerdown では再開を許さないことがあるので、鳴っていなければ次の操作（touchend・click）でもう一度
    if (on && (!started || (ctx && ctx.state !== "running" && !document.hidden))) unlock();
  };
  for (const ev of ["pointerdown", "keydown", "touchend", "click"] as const) window.addEventListener(ev, gesture, { capture: true, passive: true });

  const setOn = (v: boolean) => {
    on = v;
    save(v);
    if (v) unlock();
    else if (engine && ctx) {
      engine.fadeMaster(false);
      const c = ctx;
      window.setTimeout(() => {
        if (!on) {
          started = false;
          engine?.stop();
          void c.suspend();
          paint();
        }
      }, 700);
    }
    paint();
    host.toast(v ? `時代の音：オン${regionName ? `（${regionName}）` : ""}` : "時代の音：オフ（V で戻す）");
  };
  /** オンでもまだ鳴っていない（最初の操作の前）ときは鳴らし始める。鳴っていれば消す */
  const toggle = () => {
    if (on && !started) {
      unlock();
      paint();
      host.toast(`時代の音：オン${regionName ? `（${regionName}）` : ""}`);
    } else setOn(!on);
  };
  btn.addEventListener("click", toggle);

  // V：音のオン／オフ（入力欄では無視。修飾キーつきも無視）
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable)) return;
    if (t instanceof HTMLInputElement && !["range", "button", "checkbox", "radio", "submit", "reset"].includes(t.type)) return;
    if (e.key === "v" || e.key === "V" || (e.code === "KeyV" && !/^[a-z]$/i.test(e.key))) {
      e.preventDefault();
      toggle();
    }
  });

  /** 地図の中心（とその年）の文化圏の音楽へ（同じなら何もしない） */
  function follow() {
    if (!engine || !mod) return;
    const v = host.view();
    const r = mod.regionAt(v.lon, v.lat, host.year());
    engine.setRegion(r.region, r.variant);
    const name = mod.REGION_NAMES[r.region];
    if (name !== regionName) {
      regionName = name;
      paint();
    }
  }
  // 地図を動かし終えて落ち着いたら切り替える。年が進んで文化圏が変わる所（ビザンツ → オスマンなど）のために、ときどき見直す
  host.onMoveEnd(() => {
    clearTimeout(settle);
    settle = window.setTimeout(follow, SETTLE_MS);
  });
  window.setInterval(() => {
    if (on && started && !document.hidden) follow();
  }, 4000);

  // タブを隠したら止め、戻ったら続ける（電池のため）
  document.addEventListener("visibilitychange", () => {
    if (!ctx || !engine || !on || !started) return;
    if (document.hidden) {
      engine.stop();
      void ctx.suspend();
    } else {
      void ctx.resume().then(() => {
        if (!on) return;
        engine?.start();
        paint();
      });
    }
  });

  window.addEventListener("dial-tick", (e) => {
    const d = (e as CustomEvent<{ year?: number; milestone?: boolean }>).detail;
    if (on && engine && ctx?.state === "running") engine.tick(!!d?.milestone);
  });
}
