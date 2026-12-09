// 地図の表記の言語（E キー・「あ/A」ボタン）。英語表記モードでは地図に描く名前（国名・副ラベル・都市・海・川・湖・
// 現代の国名・戦役・人物の立ち寄り先）だけを英語にし、パネルなどの文章は日本語のまま。
// 設定は localStorage の wha.lang（"ja" | "en"）に覚え、URL の #lang=en でも開ける（src/main.ts）。

export type Lang = "ja" | "en";

const KEY = "wha.lang";

function stored(): Lang {
  try {
    return localStorage.getItem(KEY) === "en" ? "en" : "ja";
  } catch {
    return "ja";
  }
}

let cur: Lang = stored();
const listeners = new Set<(l: Lang) => void>();

export function getLang(): Lang {
  return cur;
}

export function isEn(): boolean {
  return cur === "en";
}

/** 言語を変える。persist が false なら localStorage には書かない（URL で開いたときなど） */
export function setLang(l: Lang, persist = true) {
  if (persist) {
    try {
      localStorage.setItem(KEY, l);
    } catch {
      /* 保存できなくても表示は切り替える */
    }
  }
  if (l === cur) return;
  cur = l;
  for (const f of listeners) f(l);
}

export function onLang(f: (l: Lang) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
