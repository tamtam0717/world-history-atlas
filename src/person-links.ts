// 文の中の人物名を「人物の一生」へのリンクにする（右パネルの出来事・国の情勢など）。
// 同じ名前の別人と取り違えないよう、次の場合はリンクにしない：
//   - 人物データで link_text: false にした人物（ムハンマドなど、同名の別人が多い名前）
//   - 名前の直後に数字・「世」・＝・・が続く（ナポレオン3世、ルイ＝ナポレオン）／直前にカタカナ・＝・・が続く
//   - 文の年が、その人の生年の 5 年前より前か、没年の 60 年後より後

import type { PersonIndex } from "./data";

let pattern: RegExp | null = null;
let byName = new Map<string, PersonIndex>();

export function setupPersonLinks(people: PersonIndex[] | undefined) {
  byName = new Map();
  const count = new Map<string, number>();
  for (const p of people ?? []) {
    if (p.noText) continue;
    for (const n of [p.name, ...p.aliases]) count.set(n, (count.get(n) ?? 0) + 1);
  }
  for (const p of people ?? []) {
    if (p.noText) continue;
    // 2 人以上に当てはまる別名・短すぎる名前は使わない
    for (const n of [p.name, ...p.aliases]) if (n.length >= 2 && count.get(n) === 1 && !/^[A-Za-z]/.test(n)) byName.set(n, p);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  pattern = names.length ? new RegExp(`(?<![ァ-ヶー＝・=])(${names.join("|")})(?![0-9０-９世＝・=])`, "g") : null;
}

/** エスケープ済みの HTML（タグを含まない文）の中の人物名をリンクにする */
export function linkPeople(html: string, year: number): string {
  if (!pattern) return html;
  return html.replace(pattern, (m) => {
    const p = byName.get(m);
    if (!p || year < p.born - 5 || year > p.died + 60) return m;
    return `<a href="#" class="person-link" data-person="${p.id}" title="${p.name}の一生を地図でたどる">${m}</a>`;
  });
}

/** 名前（潮流の「人物」の一覧など）がそのまま人物に当たれば、その人物 */
export function personByName(name: string): PersonIndex | undefined {
  return byName.get(name);
}
