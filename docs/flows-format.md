# 世界をめぐる流れ（data/flows）の形式

物（銀・砂糖・香辛料・茶など）と人（奴隷貿易・移民）が世界をどう流れたかを、地図の上の **線と光の粒** で見せる。

- **線の太さ＝量**：その年の量（volume）× 航路の割合（share）の平方根。
- **粒の速さと光＝勢い**：量が増えている時期は速く明るく、減っている時期は遅く暗い。
- 年ごとに変わる。

画面では「流れ」ボタンか **J** キーで表示する。表示がオフでも、流れに結びつく潮流（movements）を選ぶと、その流れだけを強調して描く。線を押すとカード（src/flow-card.ts）が出て、名前・説明・量の曲線・航路・数字の目安・出典を見られる。URL は `fl=1`（表示）と `fw=<id>`（カードの流れ）。

- ファイル：`data/flows/*.yaml`（流れの配列）。`_` で始まるファイルは流れではない。
- 経由地：`data/flows/_waypoints.yaml`。
- ビルド：`tools/build_flows.mjs`（`npm run data` の中で呼ばれる）が検証し、航路を大円に沿った点列にして atlas.json の `flows` に入れる。
- 描画：`src/flows.ts`（FlowLayer）。

## 流れ

```yaml
- id: american_silver            # 英小文字の ID（重複不可）
  name: アメリカ大陸の銀           # 表示名
  kind: goods                     # goods（物）／ people（人）／ forced（強いられた人の移動）
  movements: [american_silver]    # 関係する潮流の ID（data/movements）。これを選ぶとこの流れを強調する
  color: "#4f6688"                # 線と粒の色
  weight: 1.0                     # 線の太さの倍率（省略 1）。流れどうしの見た目の釣り合い用
  both: false                     # true＝双方向の交易（粒が両向きに流れる）。航路ごとにも書ける
  unit: スペイン領アメリカの銀の産出量（年あたり）   # 量の曲線が何の量か
  volume:                         # 量の曲線 [年, 0〜1]。最盛期を 1 とした相対値。間は直線で補う。両端の外は 0
    - [1545, 0.06]
    - [1800, 1.0]
    - [1825, 0.1]
  momentum: [[1545, 0.9], ...]    # 勢いの曲線（省略可。0.5＝横ばい。省略すると volume の前後 8 年の変化から求める）
  figures:                        # 数字の目安（カードに年つきで並ぶ。今の年以前で最も近いものを強調）
    - {year: 1590, text: 1年に約1100万ペソがスペインに届いた（Walton）}
  text: >-                        # 説明（カード）
    …
  uncertainty: >-                 # 曲線がどこまで確かか（正直に書く）
    …
  source: "https://ja.wikipedia.org/wiki/…"   # 代表の参照ページ（画像のギャラリーにも使う）
  sources:                        # 量の曲線・航路の出典（文字列か {title, url}）
    - {title: "Spanish treasure fleet", url: "https://en.wikipedia.org/wiki/Spanish_treasure_fleet"}
    - "J. TePaske, A New World of Gold and Silver (2010)"
  routes: [...]                   # 航路（下）
```

- 前近代（シルクロード・インド洋交易など）は統計がない。そのため曲線は通説の時代区分にもとづく目安とし、そのことを `uncertainty` に書く。
- 量の単位は流れごとに違い、流れどうしの量は比べられない。太さの釣り合いは `weight` で整える。

## 航路

```yaml
  routes:
    - id: peru                    # 流れの中で重複しない ID
      name: ペルーの銀（ポトシ → アリカ → … → ハバナ）
      from: 1545                  # この航路が使われた年（両端を含む）
      to: 1739
      share: [[1545, 0.75], [1739, 0.18]]   # 流れ全体のうちこの航路の割合（数か [年, 割合] の曲線。省略 1）
      secondary: true             # 細く淡く描く脇の航路（例：三角貿易のヨーロッパ → アフリカの船）
      both: true                  # 双方向
      mode: land                  # land＝航路全体が陸路（シルクロードなど）。省略は sea
      via: [potosi, "~arica", off_peru_s, callao, …, havana]
```

### 経由地（via）

- 次の3つのどれかで書く：
  - `data/cities.yaml` の都市 ID
  - `data/flows/_waypoints.yaml` の ID
  - `[経度, 緯度]`
- 経由地どうしは **大円**（地球儀の上の最短の道）で結ばれる。陸地をよけるには、海の上の経由地（`off_…`、`…_strait` など）を足す。
- **`"~id"`**（行き先に `~`）：その経由地までの区間は陸路か川（ポトシ → アリカのラバの道、カイロ → アレクサンドリアのナイル川など）。tools/check_flows.py はこの区間の陸地を数えない。
- 日付変更線をまたぐ航路（マニラ・ガレオンなど）も、そのまま書いてよい。経度はビルドで連続にし（-160 → -190）、描くときに ±180 で切る。
- 時代で道が変わるときは、航路を分けて `from`・`to` で切り替える。
  - 例：茶の canton_cape（–1875）と canton_suez（1870–）。
  - share の曲線で受け渡すとなめらかになる。

### _waypoints.yaml

```yaml
- {id: gibraltar_strait, name: ジブラルタル海峡, lon: -5.6, lat: 35.95}
```

- cities.yaml にない港と、海の上の点を書く。
- cities.yaml と同じ ID は使えない（ビルドが警告する）。

## 描き方（src/flows.ts）

- **線**：MapLibre の線のレイヤー（光の芯・縁・本体、押す判定用の透明な太い線）。地名・海の名前の下に入る。
  - 太さ＝ `weight × √(volume × share)`。脇の航路（secondary）は 0.55 倍で淡くする。
  - 地図に送る値は量子化してあり、見た目が変わる年だけ setData する（年1つの処理はほぼ増えない）。
- **粒**：地図の上の canvas に描く。
  - 粒の位置は航路の上の km で持つ。点列の画面座標は地図が動いたとき（move）だけ計算し直す。
  - 間隔は 2 の累乗 km にそろえているので、拡大しても粒が跳ばない。
  - 地球儀の裏側に回った部分は描かず、地平線の近くは薄くする。
- **アニメーション**：requestAnimationFrame で最大 30fps。
  - 描く流れがないとき、表示がオフのとき、タブが隠れているときは止める（CPU を使わない）。
  - `prefers-reduced-motion` のときは1回だけ描く。
  - 粒の数の上限：スマホ 450、PC 900。

## 確かめ方

- `npm run data`：形式・ID・経由地・曲線の警告。
- `FLOW_LAND_CACHE=/tmp/flow_land.wkb /home/user/venv/bin/python tools/check_flows.py [しきい値km]`：海の区間が陸地を通っていないか（既定 15km）。
  - 初回は全ピースの和を作るので数分かかる。
  - 港の近く（端から 25km）は数えない。
