#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""赛事目录：城市、坐标、起止年份、级别来源。

坐标取城市中心（非球场），2 位小数足够 1:110m 世界地图使用。
同一个名称在两个巡回赛里级别不同时（Beijing / Dubai / Doha / Tokyo …），
由 tag 后缀 ` WTA` 区分，字符串以 " WTA" 结尾即表示女子赛事专属映射。

level 约定：slam / m1000 / w1000 / m500 / w500 / m250 / w250 / legacy / finals / team
"""

from __future__ import annotations

import json
from pathlib import Path

# tag, country, city, lat, lon, since, until, level, slam, aliases
_CATALOGUE = [
    # ---------------- 大满贯 ----------------
    ("Australian Open", "Australia", "Melbourne", -37.82, 144.96, 2000, None, "slam", True, []),
    ("Roland Garros", "France", "Paris", 48.86, 2.35, 2000, None, "slam", True, ["French Open"]),
    ("Wimbledon", "United Kingdom", "London", 51.51, -0.13, 2000, None, "slam", True, []),
    ("Us Open", "United States", "New York", 40.71, -74.01, 2000, None, "slam", True, ["US Open"]),

    # ---------------- ATP 1000 ----------------
    ("Indian Wells Masters", "United States", "Indian Wells", 33.72, -116.30, 2000, None, "m1000", False, ["BNP Paribas Open"]),
    ("Miami Masters", "United States", "Miami", 25.76, -80.19, 2000, None, "m1000", False, ["Miami Open"]),
    ("Monte Carlo Masters", "Monaco", "Monte Carlo", 43.74, 7.43, 2000, None, "m1000", False, ["Monte-Carlo Masters", "Monte Carlo"]),
    ("Rome Masters", "Italy", "Rome", 41.90, 12.50, 2000, None, "m1000", False, ["Internazionali BNL d'Italia"]),
    ("Hamburg Masters", "Germany", "Hamburg", 53.55, 9.99, 2000, 2008, "m1000", False, []),
    ("Madrid Masters", "Spain", "Madrid", 40.42, -3.70, 2002, None, "m1000", False, ["Mutua Madrid Open"]),
    ("Canada Masters", "Canada", "Toronto", 43.65, -79.38, 2000, None, "m1000", False, ["Rogers Cup", "National Bank Open", "Toronto Masters", "Montreal Masters"]),
    ("Cincinnati Masters", "United States", "Cincinnati", 39.10, -84.51, 2000, None, "m1000", False, ["Western & Southern Open"]),
    ("Shanghai Masters", "China", "Shanghai", 31.23, 121.47, 2009, None, "m1000", False, ["Rolex Shanghai Masters"]),
    ("Paris Masters", "France", "Paris", 48.86, 2.35, 2000, None, "m1000", False, ["Paris Rolex Masters", "Rolex Paris Masters"]),

    # ---------------- ATP 500 ----------------
    ("Rotterdam", "Netherlands", "Rotterdam", 51.92, 4.48, 2000, None, "m500", False, ["ABN AMRO Open"]),
    ("Dubai", "United Arab Emirates", "Dubai", 25.20, 55.27, 2000, None, "m500", False, ["Dubai Tennis Championships"]),
    ("Rio de Janeiro", "Brazil", "Rio de Janeiro", -22.91, -43.17, 2014, None, "m500", False, ["Rio Open"]),
    ("Acapulco", "Mexico", "Acapulco", 16.85, -99.82, 2000, None, "m500", False, ["Mexican Open"]),
    ("Barcelona", "Spain", "Barcelona", 41.39, 2.17, 2000, None, "m500", False, ["Barcelona Open"]),
    ("Queen's Club", "United Kingdom", "London", 51.51, -0.13, 2000, 2024, "m500", False, ["HSBC Championships", "Queen's"]),
    ("Halle", "Germany", "Halle", 52.06, 8.36, 2000, None, "m500", False, ["Terra Wortmann Open"]),
    ("Washington", "United States", "Washington", 38.91, -77.04, 2000, 2024, "m500", False, ["Citi Open"]),
    ("Beijing", "China", "Beijing", 39.90, 116.41, 2004, None, "m500", False, ["China Open"]),
    ("Tokyo", "Japan", "Tokyo", 35.68, 139.69, 2000, None, "m500", False, ["Rakuten Japan Open"]),
    ("Basel", "Switzerland", "Basel", 47.56, 7.59, 2000, None, "m500", False, ["Swiss Indoors"]),
    ("Vienna", "Austria", "Vienna", 48.21, 16.37, 2000, None, "m500", False, ["Erste Bank Open"]),
    ("St. Petersburg", "Russia", "St. Petersburg", 59.93, 30.36, 2000, 2021, "m500", False, []),
    ("Valencia", "Spain", "Valencia", 39.47, -0.38, 2000, 2015, "m500", False, []),
    ("Shenzhen", "China", "Shenzhen", 22.54, 114.06, 2015, 2017, "m500", False, []),
    ("Antwerp", "Belgium", "Antwerp", 51.22, 4.40, 2016, None, "m500", False, ["European Open"]),
    ("Astana", "Kazakhstan", "Astana", 51.17, 71.43, 2020, None, "m500", False, ["Almaty Open", "Almaty"]),
    ("Munich", "Germany", "Munich", 48.14, 11.58, 2000, None, "m500", False, ["BMW Open"]),
    ("Dallas", "United States", "Dallas", 32.78, -96.80, 2022, None, "m500", False, []),
    ("Doha", "Qatar", "Doha", 25.29, 51.53, 2000, None, "m500", False, ["Qatar Open"]),

    # ---------------- WTA 1000 ----------------
    # 注意：数据里的赛事名本身就是 "Indian Wells" / "Miami" / "Rome" 等，
    # 与 ATP 同名，因此这里不写 " WTA" 后缀；区分巡回赛靠 level 前缀（w* 只用于 WTA）。
    ("Indian Wells", "United States", "Indian Wells", 33.72, -116.30, 2000, None, "w1000", False, []),
    ("Miami", "United States", "Miami", 25.76, -80.19, 2000, None, "w1000", False, []),
    ("Madrid", "Spain", "Madrid", 40.42, -3.70, 2000, None, "w1000", False, ["Mutua Madrid Open"]),
    ("Rome", "Italy", "Rome", 41.90, 12.50, 2000, None, "w1000", False, ["Internazionali BNL d'Italia"]),
    ("Montreal", "Canada", "Montreal", 45.50, -73.57, 2000, None, "w1000", False, ["Rogers Cup", "National Bank Open"]),
    ("Cincinnati", "United States", "Cincinnati", 39.10, -84.51, 2000, None, "w1000", False, ["Western & Southern Open"]),
    ("Wuhan", "China", "Wuhan", 30.59, 114.31, 2014, None, "w1000", False, ["Dongfeng Voyah Wuhan Open"]),
    ("Beijing", "China", "Beijing", 39.90, 116.41, 2000, None, "w1000", False, ["China Open"]),
    ("Guadalajara", "Mexico", "Guadalajara", 20.67, -103.35, 2021, None, "w1000", False, ["Guadalajara Open"]),
    ("Dubai", "United Arab Emirates", "Dubai", 25.20, 55.27, 2000, None, "w1000", False, ["Dubai Duty Free Tennis Championships"]),
    ("Doha", "Qatar", "Doha", 25.29, 51.53, 2000, None, "w1000", False, ["Qatar TotalEnergies Open"]),
    ("Charleston", "United States", "Charleston", 32.78, -79.93, 2000, None, "w1000", False, ["Credit One Charleston Open"]),

    # ---------------- WTA 500 ----------------
    ("Abu Dhabi", "United Arab Emirates", "Abu Dhabi", 24.45, 54.38, 2021, None, "w500", False, ["Mubadala Abu Dhabi Open"]),
    ("Adelaide", "Australia", "Adelaide", -34.93, 138.60, 2000, None, "w500", False, []),
    ("Brisbane", "Australia", "Brisbane", -27.47, 153.03, 2000, None, "w500", False, []),
    ("Sydney", "Australia", "Sydney", -33.87, 151.21, 2000, 2022, "w500", False, []),
    ("Eastbourne", "United Kingdom", "Eastbourne", 50.77, 0.28, 2000, None, "w500", False, []),
    ("Berlin", "Germany", "Berlin", 52.52, 13.40, 2000, None, "w500", False, []),
    ("Bad Homburg", "Germany", "Bad Homburg", 50.23, 8.61, 2021, None, "w500", False, []),
    ("Stuttgart", "Germany", "Stuttgart", 48.78, 9.18, 2000, None, "w500", False, ["Porsche Tennis Grand Prix"]),
    ("San Diego", "United States", "San Diego", 32.72, -117.16, 2021, None, "w500", False, []),
    ("San Jose", "United States", "San Jose", 37.34, -121.89, 2000, 2022, "w500", False, []),
    ("Tokyo", "Japan", "Tokyo", 35.68, 139.69, 2000, None, "w500", False, ["Pan Pacific Open"]),
    ("Zhengzhou", "China", "Zhengzhou", 34.75, 113.63, 2023, None, "w500", False, []),
    ("Ningbo", "China", "Ningbo", 29.87, 121.55, 2023, None, "w500", False, []),
    ("Seoul", "South Korea", "Seoul", 37.57, 126.98, 2000, None, "w500", False, []),
    ("Ostrava", "Czechia", "Ostrava", 49.82, 18.26, 2000, None, "w500", False, []),
    ("Linz", "Austria", "Linz", 48.31, 14.29, 2000, None, "w500", False, ["Upper Austria Ladies Linz"]),
    ("Monterrey", "Mexico", "Monterrey", 25.69, -100.32, 2000, None, "w500", False, ["Abierto GNP Seguros"]),
    ("Merida", "Mexico", "Merida", 20.97, -89.62, 2021, None, "w500", False, []),
    ("Warsaw", "Poland", "Warsaw", 52.23, 21.01, 2000, None, "w500", False, ["BNP Paribas Warsaw Open"]),
    ("Strasbourg", "France", "Strasbourg", 48.57, 7.75, 2000, None, "w500", False, ["Internationaux de Strasbourg"]),
    ("Hamburg", "Germany", "Hamburg", 53.55, 9.99, 2000, None, "w500", False, []),
    ("Toronto", "Canada", "Toronto", 43.65, -79.38, 2000, None, "w1000", False, []),
    ("Washington", "United States", "Washington", 38.91, -77.04, 2000, None, "w500", False, ["Mubadala Citi DC Open"]),
    ("Cleveland", "United States", "Cleveland", 41.50, -81.69, 2000, None, "w500", False, ["Tennis in the Land"]),
    ("Queen's Club", "United Kingdom", "London", 51.51, -0.13, 2025, None, "w500", False, ["HSBC Championships"]),
    # 2021—2023 的临时站点：芝加哥、圣彼得堡（WTA）、瓜达拉哈拉第二站
    ("Chicago", "United States", "Chicago", 41.88, -87.63, 2021, 2023, "w500", False, []),
    ("Moscow", "Russia", "Moscow", 55.76, 37.62, 2000, None, "w500", False, ["Kremlin Cup"]),
    # 注意：WTA 的 St. Petersburg 赛事名与 ATP 完全相同，"St. Petersburg" 是 W 侧标签，
    # 靠 level 前缀区分巡回赛（见 build_data.match_catalogue）。
    ("St. Petersburg", "Russia", "St. Petersburg", 59.93, 30.36, 2021, 2022, "w500", False, []),
    # 2021 澳网后隔离期在墨尔本 Park 举办的临时热身赛
    ("Gippsland Trophy", "Australia", "Melbourne", -37.82, 144.96, 2021, 2021, "w500", False, []),
    ("Grampians Trophy", "Australia", "Melbourne", -37.82, 144.96, 2021, 2021, "w500", False, []),
    ("Yarra Valley Classic", "Australia", "Melbourne", -37.82, 144.96, 2021, 2021, "w500", False, []),
    # 历史 WTA 站点（停办或降级），用于地图上的年代对比
    ("Antwerp", "Belgium", "Antwerp", 51.22, 4.40, 2000, 2024, "w500", False, []),
    ("Birmingham", "United Kingdom", "Birmingham", 52.49, -1.89, 2000, 2024, "w500", False, ["Aegon Classic"]),
    ("Brussels", "Belgium", "Brussels", 50.85, 4.35, 2000, 2013, "w500", False, []),
    ("Carlsbad", "United States", "San Diego", 33.16, -117.35, 2000, 2014, "w500", False, ["La Costa"]),
    ("Los Angeles", "United States", "Los Angeles", 34.05, -118.24, 2000, 2010, "w500", False, ["LA Women's Tennis Championships"]),
    ("New Haven", "United States", "New Haven", 41.31, -72.92, 2000, 2018, "w500", False, ["Pilot Pen Tennis"]),
    ("Stuttgart Masters", "Germany", "Stuttgart", 48.78, 9.18, 2000, 2001, "m1000", False, []),
    ("Stanford", "United States", "San Francisco", 37.77, -122.42, 2000, 2017, "w500", False, ["Bank of the West Classic"]),
    ("Zhuhai", "China", "Zhuhai", 22.27, 113.58, 2000, 2023, "w500", False, []),
]


def catalogue_rows():
    out = []
    for tag, country, city, lat, lon, since, until, level, slam, aliases in _CATALOGUE:
        out.append({
            "tag": tag,
            "country": country,
            "city": city,
            "latitude": lat,
            "longitude": lon,
            "since": since,
            "until": until or 2030,
            "level": level,
            "slam": "1" if slam else "",
            "aliases": "|".join(aliases),
        })
    supplement_path = Path(__file__).resolve().parent.parent / "data" / "event_locations_supplemental.json"
    supplement = json.loads(supplement_path.read_text(encoding="utf-8"))
    for event in supplement["events"]:
        out.append({
            "tag": event["tag"],
            "country": event["country"],
            "city": event["city"],
            "latitude": event["latitude"],
            "longitude": event["longitude"],
            "since": event["since"],
            "until": event["until"],
            "level": event["level"],
            "slam": "1" if event["slam"] else "",
            "aliases": "|".join(event["aliases"]),
        })
    return out


if __name__ == "__main__":
    import csv

    target = Path(__file__).resolve().parent.parent / "data" / "event_catalogue.csv"
    target.parent.mkdir(parents=True, exist_ok=True)
    rows = catalogue_rows()
    with target.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)
    print(f"已写出 {target}（{len(rows)} 项）")
