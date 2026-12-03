"""「世界をめぐる流れ」（data/flows）の海の航路が陸地の上を通っていないかを確かめる。

使い方: /home/user/venv/bin/python tools/check_flows.py [しきい値km（既定 15）]

- 陸地はピース地図（public/data/pieces.topo.json）の全ピースの和。初回に scratch へ保存して使い回す（環境変数 FLOW_LAND_CACHE）。
- 海の区間（routes の land に書いた区間と mode: land の航路を除く）を大円に沿って 0.1 度おきに区切り、
  陸地に入る長さを数える。港（区間の端）から 25km 以内は数えない（港の座標が少し内陸にあることが多いため）。
- しきい値を超えた区間を「流れ / 航路 / 区間番号（経由地 → 経由地）: 陸地 xx km」の形で出す。
"""

import json
import math
import os
import sys

import shapely
import yaml
from shapely.geometry import LineString

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("FLOW_LAND_CACHE", "/tmp/flow_land.wkb")
THRESH = float(sys.argv[1]) if len(sys.argv) > 1 else 15.0
PORT_KM = 25.0


def land():
    if os.path.exists(CACHE):
        with open(CACHE, "rb") as f:
            return shapely.from_wkb(f.read())
    import geopandas as gpd

    g = gpd.read_file(os.path.join(ROOT, "public", "data", "pieces.topo.json"))
    u = g.geometry.buffer(0).union_all()
    with open(CACHE, "wb") as f:
        f.write(shapely.to_wkb(u))
    return u


def slerp(a, b, step=0.1):
    l1, p1, l2, p2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    v1 = (math.cos(p1) * math.cos(l1), math.cos(p1) * math.sin(l1), math.sin(p1))
    v2 = (math.cos(p2) * math.cos(l2), math.cos(p2) * math.sin(l2), math.sin(p2))
    d = max(-1.0, min(1.0, sum(x * y for x, y in zip(v1, v2))))
    ang = math.acos(d)
    n = max(1, math.ceil(math.degrees(ang) / step))
    out = []
    for i in range(n + 1):
        t = i / n
        if ang < 1e-9:
            k1, k2 = 1 - t, t
        else:
            k1 = math.sin((1 - t) * ang) / math.sin(ang)
            k2 = math.sin(t * ang) / math.sin(ang)
        x, y, z = (k1 * v1[j] + k2 * v2[j] for j in range(3))
        out.append((math.degrees(math.atan2(y, x)), math.degrees(math.atan2(z, math.hypot(x, y)))))
    return out, math.degrees(ang) * 111.2


def main():
    with open(os.path.join(ROOT, "data", "cities.yaml")) as f:
        cities = yaml.safe_load(f)
    pts = {c["id"]: (c["lon"], c["lat"]) for c in cities if "lon" in c}
    with open(os.path.join(ROOT, "data", "flows", "_waypoints.yaml")) as f:
        for w in yaml.safe_load(f):
            pts[w["id"]] = (w["lon"], w["lat"])
    L = land()
    shapely.prepare(L)
    bad = 0
    d = os.path.join(ROOT, "data", "flows")
    for fn in sorted(os.listdir(d)):
        if fn.startswith("_") or not fn.endswith(".yaml"):
            continue
        with open(os.path.join(d, fn)) as f:
            flows = yaml.safe_load(f)
        for fl in flows:
            for r in fl.get("routes", []):
                if r.get("mode") == "land":
                    continue
                via = [tuple(v) if isinstance(v, list) else pts[v.lstrip("~")] for v in r["via"]]
                names = [v if isinstance(v, str) else f"[{v[0]},{v[1]}]" for v in r["via"]]
                for k in range(len(via) - 1):
                    if isinstance(r["via"][k + 1], str) and r["via"][k + 1].startswith("~"):
                        continue  # 陸路・川の区間
                    seq, km = slerp(via[k], via[k + 1])
                    # 日付変更線をまたぐ区間は経度を連続させる
                    for i in range(1, len(seq)):
                        lon = seq[i][0]
                        while lon - seq[i - 1][0] > 180:
                            lon -= 360
                        while lon - seq[i - 1][0] < -180:
                            lon += 360
                        seq[i] = (lon, seq[i][1])
                    if km < 1:
                        continue
                    # 端から PORT_KM 以内を除く
                    n = len(seq) - 1
                    cut = PORT_KM / km
                    lo = math.floor(cut * n) if k == 0 or isinstance(r["via"][k], str) else 0
                    hi = n - (math.floor(cut * n) if isinstance(r["via"][k + 1], str) else 0)
                    if hi - lo < 1:
                        continue
                    line = LineString(seq[lo : hi + 1])
                    inter = line.intersection(L)
                    on = inter.length * 111.2 * math.cos(math.radians((via[k][1] + via[k + 1][1]) / 2))
                    if on > THRESH:
                        bad += 1
                        print(f"{fl['id']} / {r['id']} / {k}（{names[k]} → {names[k + 1]}）: 陸地 {on:.0f} km / {km:.0f} km")
    print(f"しきい値 {THRESH} km を超えた区間: {bad}")


if __name__ == "__main__":
    main()
