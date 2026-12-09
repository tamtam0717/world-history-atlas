// 英語表記（en:）を YAML に書き込む一回きりの道具（英語表記モードのデータ作り。docs/data-format.md の「英語表記」）。
// コメントや書式を崩さないよう、YAML を読み直さずに行を足す。すでに en: がある項目は上書きしない。
//
//   node tools/en_apply.mjs polities 政体.tsv [時期名.tsv]
//     政体.tsv：「ID<TAB>英語名」。各政体の name: の次の行に en: を足す
//     時期名.tsv：「ID<TAB>names の番号（0 から）<TAB>英語名」。names の項目（{…} の1行）の末尾に en: を足す
//   node tools/en_apply.mjs cities 都市.tsv [時期名.tsv]
//     都市.tsv：「ID<TAB>英語名」。data/cities.yaml の各都市の name: の次の行に en: を足す
//     時期名.tsv：「ID<TAB>names の番号<TAB>英語名」
//   node tools/en_apply.mjs seas 海.tsv
//     海.tsv：「日本語名<TAB>英語名」。data/seas.yaml の {name: …} の末尾に en: を足す
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [mode, mainTsv, namesTsv] = process.argv.slice(2);

const readTsv = (f) =>
  f
    ? fs
        .readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => l.trim() && !l.startsWith("#"))
        .map((l) => l.split("\t"))
    : [];

/** YAML の値として安全な書き方（必要なら二重引用符） */
export function yamlStr(s, flow = false) {
  const plain = flow ? /^[A-Za-zÀ-ɏḀ-ỿʻʼ][^:#{}[\],"&*!|>%@`]*$/ : /^[A-Za-zÀ-ɏḀ-ỿʻʼ][^:#{}[\]"&*!|>%@`]*$/;
  return plain.test(s) && !/\s$/.test(s) && !/: /.test(s) ? s : JSON.stringify(s);
}

function applyIds(files, main, names, idRe, nameLine) {
  const en = new Map(main.map(([id, e]) => [id, e]));
  const nen = new Map(names.map(([id, k, e]) => [`${id}|${k}`, e]));
  let added = 0;
  let addedNames = 0;
  for (const file of files) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const out = [];
    let id = null;
    let nameDone = false;
    let inNames = false;
    let k = 0;
    let hasEn = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const m = idRe.exec(l);
      if (m) {
        id = m[1];
        nameDone = false;
        inNames = false;
        // この項目にすでに en: があるか（次の項目まで）
        hasEn = false;
        for (let j = i + 1; j < lines.length && !idRe.test(lines[j]); j++) if (/^ {2}en:/.test(lines[j])) hasEn = true;
      }
      out.push(l);
      if (!id) continue;
      if (/^ {2}names:\s*$/.test(l)) {
        inNames = true;
        k = 0;
        continue;
      }
      if (inNames) {
        if (/^ {4}- \{.*\}\s*(#.*)?$/.test(l)) {
          const e = nen.get(`${id}|${k}`);
          if (e && !/[{,]\s*en:/.test(l)) {
            out[out.length - 1] = l.replace(/\}(\s*(#.*)?)$/, `, en: ${yamlStr(e, true)}}$1`);
            addedNames++;
          }
          k++;
          continue;
        }
        if (!/^ {4}/.test(l)) inNames = false;
      }
      if (!nameDone && nameLine.test(l)) {
        nameDone = true;
        const e = en.get(id);
        if (e && !hasEn) {
          out.push(`  en: ${yamlStr(e)}`);
          added++;
        }
      }
    }
    fs.writeFileSync(file, out.join("\n"));
  }
  console.log(`en: ${added} / ${main.length}、names の en: ${addedNames} / ${names.length}`);
}

if (mode === "polities") {
  const dir = path.join(ROOT, "data", "polities");
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => path.join(dir, f));
  applyIds(files, readTsv(mainTsv), readTsv(namesTsv), /^- id:\s*(\S+)/, /^ {2}name:/);
} else if (mode === "cities") {
  applyIds([path.join(ROOT, "data", "cities.yaml")], readTsv(mainTsv), readTsv(namesTsv), /^- id:\s*(\S+)/, /^ {2}name:/);
} else if (mode === "seas") {
  const en = new Map(readTsv(mainTsv).map(([ja, e]) => [ja, e]));
  const file = path.join(ROOT, "data", "seas.yaml");
  let n = 0;
  const out = fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((l) => {
      const m = /^- \{name: ([^,]+),/.exec(l);
      const e = m && en.get(m[1].trim());
      if (!e || /en:/.test(l)) return l;
      n++;
      return l.replace(/\}(\s*(#.*)?)$/, `, en: ${yamlStr(e, true)}}$1`);
    });
  fs.writeFileSync(file, out.join("\n"));
  console.log(`seas: en ${n} / ${en.size}`);
} else {
  console.error("使い方: node tools/en_apply.mjs polities|cities|seas 英語名.tsv [時期名.tsv]");
  process.exit(1);
}
