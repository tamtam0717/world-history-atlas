// 地図の中心（経度・緯度）→ 文化圏。海の上でも、いちばん近そうな文化圏を返す

import type { RegionId } from "./styles";

export function regionAt(lon: number, lat: number, year = 2000): { region: RegionId; variant: string } {
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  const r = (region: RegionId, variant = "") => ({ region, variant });

  // 時代で文化圏が変わる所：ビザンツ（コンスタンティノープルは 1453 年まで、アナトリアはマンツィケルトの 1071 年まで）、
  // アル＝アンダルス（711 年〜。1249 年からはグラナダだけ、1492 年まで）
  if (lat >= 39.5 && lat < 42 && lon >= 26 && lon < 30.5) return r(year < 1453 ? "east" : "islam");
  if (year < 1071 && lat >= 36 && lat < 42 && lon >= 26 && lon < 41) return r("east");
  if (year >= 711 && year < 1249 && lat >= 36 && lat < 39 && lon >= -9.5 && lon < 0) return r("islam");
  if (year >= 1249 && year < 1492 && lat >= 36 && lat < 37.6 && lon >= -6 && lon < -1.6) return r("islam");

  // オセアニア（オーストラリア・ニュージーランド・太平洋の島々。ハワイを含む）
  if (lat < -10 && lon >= 112) return r("oceania", lon < 155 && lat > -45 ? "australia" : "");
  if (lon >= 140 && lat < 25 && lat >= -10 && !(lon < 146 && lat > 12)) return r("oceania", "");
  if ((lon <= -125 || lon >= 165) && lat < 30 && lat > -60) return r("oceania", "");
  // 南北アメリカ（グリーンランドを含む）
  if (lon < -25 && lon > -170) return r("americas", lat > 24 ? "north" : "");
  if (lon <= -170) return r(lat > 50 ? "americas" : "oceania", lat > 50 ? "north" : "");
  // 東南アジア
  if (lon >= 92 && lon < 141 && lat >= -11 && lat < 21 && !(lon >= 105 && lon < 110 && lat > 18.5 && lat < 21 && lon < 108)) return r("sea");
  // 東アジア（中国・朝鮮・日本・モンゴル・チベット）
  if (lon >= 97 && lat >= 18 && lat < 56) return r("eastasia", lon >= 129 && lat >= 30 && lat < 46 ? "japan" : "");
  if (lon >= 78 && lat >= 28 && lat < 50 && !(lon < 88 && lat > 36 && lat < 50 && lon < 80)) return r("eastasia");
  // ロシア（シベリアを含む）・東欧
  if (lat >= 50 && lon >= 40) return r("east");
  // 南アジア
  if (lon >= 61 && lon < 97 && lat < 36 && lat > -10 && !(lon < 70 && lat > 29)) return r("south");
  if (lon >= 50 && lat < -10 && lon < 112) return r(lon < 70 ? "africa" : "oceania", lon >= 70 ? "australia" : "");
  if (lon >= 55 && lat < 5) return r("south");
  // 中央アジア・イラン・アナトリア・中東・北アフリカ
  if (lat >= 35 && lat < 50 && lon >= 46) return r("islam");
  if (lat >= 12 && lat < 42 && lon >= 26 && lon < 75) {
    // エーゲ海（ギリシア側）は東欧（正教）
    if (lat >= 35 && lon < 26.5) return r("east");
    return r("islam");
  }
  if (lat >= 17 && lat < 37.5 && lon >= -18 && lon < 35) return r("islam");
  if (lat >= 12 && lat < 17 && lon >= 32 && lon < 55) return r("islam");
  // サハラ以南アフリカ
  if (lat < 17 && lon >= -25 && lon < 55) return r("africa");
  // 東欧（バルカン・ポーランド以東）と西欧
  if (lat >= 36 && lat < 50 && lon >= 19 && lon < 46) return r("east");
  if (lat >= 50 && lon >= 22) return r("east");
  if (lat >= 46 && lat < 50 && lon >= 22) return r("east");
  return r("west");
}

/** 国コード → 代表点（その国の最も大きいピースの重心。潮流がどの文化圏のものかを決めるのに使う） */
const ISO_PTS =
  "ABW-70,13 AFG64,31 AGO23,-12 AIA-63,18 ALB21,41 AND2,43 ARE54,24 ARG-61,-37 ARM45,40 ATF69,-49 ATG-62,18 AUS122,-25 AUT14,48 AZE48,40 BDI30,-3 BEL6,50 BEN2,9 BES-68,12 BFA-4,10 BGD92,23 BGR27,42 BHR51,26 BHS-78,25 BIH18,44 BLM-63,18 BLR27,52 BLZ-89,17 BMU-65,32 BOL-62,-17 BRA-65,-4 BRB-60,13 BRN115,4 BTN90,28 BWA26,-22 CAF23,7 CAN-100,55 CCK97,-12 CHE9,47 CHL-74,-51 CHN110,33 CIV-3,9 CLP-109,10 CMR14,8 COD25,1 COG17,2 COK-160,-21 COL-72,-2 COM43,-12 CPV-23,16 CRI-84,9 CUB-78,21 CUW-69,12 CXR106,-10 CYM-81,19 CYP33,35 CZE13,49 DEU13,54 DJI42,11 DMA-61,16 DNK8,56 DOM-71,19 DZA5,24 ECU-77,-2 EGY28,25 ERI42,13 ESH-15,23 ESP-6,39 EST24,59 ETH42,5 FIN27,69 FJI180,-17 FRA-1,44 FSM158,7 GAB13,0 GBR-2,53 GEO46,42 GHA-1,9 GIN-9,12 GLP-62,16 GMB-16,13 GNB-14,12 GNQ10,1 GRC21,40 GRD-62,12 GRL-35,77 GTM-90,17 GUF-53,4 GUY-59,3 HMD74,-53 HND-86,15 HRV16,44 HTI-72,19 HUN18,46 IDN114,-1 IND79,22 IOT72,-7 IRL-10,52 IRN57,30 IRQ42,33 ISL-16,65 ISR35,31 ITA9,41 JAM-77,18 JOR37,30 JPN143,43 KAZ71,48 KEN38,3 KGZ75,41 KHM105,14 KIR-157,2 KNA-63,17 KOR129,36 KWT47,30 LAO106,17 LBN36,34 LBR-9,7 LBY22,24 LCA-61,14 LIE10,47 LKA81,8 LSO29,-30 LTU25,54 LUX6,50 LVA21,57 MAF-63,18 MAR-3,33 MCO7,44 MDA29,47 MDG46,-22 MDV73,-1 MEX-106,29 MHL170,6 MKD22,41 MLI-3,21 MLT14,36 MMR97,26 MNE19,43 MNG104,43 MOZ38,-12 MRT-10,21 MSR-62,17 MTQ-61,15 MUS58,-20 MWI35,-12 MYS117,5 MYT45,-13 NAM18,-27 NCL165,-21 NER13,20 NFK168,-29 NGA4,10 NIC-84,14 NIU-170,-19 NLD6,53 NOR10,62 NPL83,29 NRU167,-1 NZL172,-44 OMN54,18 PAK65,28 PAN-78,8 PCN-128,-24 PER-73,-10 PHL119,10 PLW135,8 PNG142,-7 POL23,53 PRK128,40 PRT-27,38 PRY-61,-22 PYF-149,-18 QAT51,25 REU56,-21 ROU21,46 RUS45,57 RWA30,-2 SAU50,23 SDN29,20 SEN-15,15 SGP104,1 SGS-36,-54 SHN-11,-39 SLB160,-10 SLE-11,9 SLV-88,14 SMR12,44 SOM50,10 SPM-56,47 SRB20,45 SSD32,7 STP7,0 SUR-56,4 SVK19,48 SVN15,46 SWE21,68 SWZ32,-27 SXM-63,18 SYC46,-9 SYR38,34 TCA-72,22 TCD21,18 TGO1,10 THA99,19 TJK73,38 TKL-172,-9 TKM54,41 TLS126,-9 TON-175,-21 TTO-61,11 TUN10,32 TUR33,38 TUV179,-9 TWN121,24 TZA33,-1 UGA34,4 UKR30,51 UMI-162,6 URY-56,-32 USA-98,39 UZB57,43 VAT12,42 VCT-61,13 VEN-64,6 VGB-65,18 VNM105,19 VUT167,-15 WLF-176,-13 WSM-172,-14 XKX21,42 YEM49,17 ZAF19,-31 ZMB24,-16 ZWE27,-19";

let isoMap: Map<string, [number, number]> | null = null;
export function isoPoint(iso: string): [number, number] | null {
  if (!isoMap) {
    isoMap = new Map();
    for (const s of ISO_PTS.split(" ")) {
      const m = /^([A-Z]{3})(-?\d+),(-?\d+)$/.exec(s);
      if (m) isoMap.set(m[1], [Number(m[2]), Number(m[3])]);
    }
  }
  return isoMap.get(iso) ?? null;
}
