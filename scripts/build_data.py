#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""数据构建：把 Sackmann 年度 CSV 合并、清洗、判定赛事级别，产出前端直接消费的文件。

用法（项目根目录）：
    python scripts/build_data.py              # 使用 data/raw/ 下所有年度文件
    python scripts/build_data.py --raw-dir G:/tennis   # 指定放原始 CSV 的目录

输入（两种都支持，可混用，按文件名自动识别）：
    data/raw/atp_matches_YYYY.csv / wta_matches_YYYY.csv     ← Aneeshers 归档里的年份文件
    data/raw/atp_matches_2000_2026.csv                       ← 已合并的整体文件
    （会把 data/ 下旧的 atp_matches_2000_2026.csv 也当作输入，便于平滑迁移）

输出：
    data/matches_atp.csv / data/matches_wta.csv   精简赛后表（前端解析用）
    data/catalogue_atp.json / data/catalogue_wta.json  赛事目录：城市、坐标、级别、起止年、历届
    data/data_manifest.json                        构建报告：覆盖区间、缺口、未分级赛事

设计原则：
1. 级别判定优先用目录（event_catalogue.csv 的 name+alias+code 三元匹配），
   不依赖每年 draw_size 变化；未命中目录的赛事不硬猜，写入报告供人工补充。
2. WTA 2000—2008 用 T1—T5 旧分级，与现在的 1000/500 不可比，单独标为 legacy 并默认不显示。
3. 团体赛（戴维斯杯、比利·简·金杯）与年终总决赛不属于巡回赛级别，标为 team / finals。
4. 250 及以下录进目录但不在默认地图显示，保留给“显示全部”开关用。
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import re
from collections import Counter, defaultdict
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
RAW = DATA / "raw"

MIN_YEAR, MAX_YEAR = 2000, 2026

# ---------------------------------------------------------------- 级别字典
LEVEL_ORDER = ["slam", "finals", "m1000", "w1000", "m500", "w500", "m250", "w250", "legacy", "team", "challenger", "other"]
LEVEL_LABELS = {
    "slam": "大满贯",
    "finals": "年终总决赛",
    "m1000": "ATP 1000",
    "w1000": "WTA 1000",
    "m500": "ATP 500",
    "w500": "WTA 500",
    "m250": "ATP 250",
    "w250": "WTA 250",
    "legacy": "旧分级（T1—T5）",
    "team": "团体赛",
    "challenger": "挑战赛",
    "other": "其他",
}
LEVEL_RANK = {"slam": 0, "finals": 1, "m1000": 2, "w1000": 2, "m500": 3, "w500": 3,
              "m250": 4, "w250": 4, "legacy": 5, "team": 6, "challenger": 7, "other": 8}

# WTA 旧分级（2000—2008）→ 现代等价
LEGACY_WTA = {"T1": ("w1000", "Tier I"), "T2": ("w1000", "Tier II"),
              "T3": ("w500", "Tier III"), "T4": ("w500", "Tier IV"), "T5": ("w250", "Tier V")}

SLAM_NAMES = {"australian open", "roland garros", "wimbledon", "us open", "usopen"}

FINALS_PATTERN = re.compile(r"(tour finals|next gen finals|finals|wta finals|atp finals)", re.I)
TEAM_PATTERN = re.compile(r"(davis cup|fed cup|bjk cup|billie jean king cup|united cup|olympic|olympics|atp cup|world team|hopman)", re.I)


def norm(name: str) -> str:
    import unicodedata

    s = unicodedata.normalize("NFKD", name or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"['’`]", "", s)
    s = re.sub(r"[^A-Za-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip().casefold()


def city_key(city: str, country: str) -> str:
    c = country.replace("United States of America", "United States")
    return f"{norm(city)}|{norm(c)}"


# ---------------------------------------------------------------- 读取原始
def extract_archive(zip_path: Path) -> tuple[dict[str, int], list[str]]:
    """把下载的 GitHub 归档 zip 里的年度赛果解压到 data/raw/。

    只解压 `.../atp/atp_matches_YYYY.csv` 与 `.../wta/wta_matches_YYYY.csv`，
    其余（逐分数据、挑战赛等）不落盘，避免占用空间。
    """
    import zipfile

    raw_dir = DATA / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    pattern = re.compile(r"/(atp|wta)/(?:\1_matches)_(\d{4}|doubles)\.csv$")
    players_re = re.compile(r"/(atp|wta)/(?:\1_players)\.csv$")
    saved: dict[str, int] = {}
    skipped: list[str] = []
    with zipfile.ZipFile(zip_path) as archive:
        for info in archive.infolist():
            if players_re.search(info.filename):
                target = raw_dir / Path(info.filename).name
                if not (target.exists() and target.stat().st_size == info.file_size):
                    with archive.open(info) as src, target.open("wb") as dst:
                        dst.write(src.read())
                continue
            match = pattern.search(info.filename)
            if not match or not match.group(2).isdigit():
                skipped.append(info.filename)
                continue
            year = int(match.group(2))
            if year < MIN_YEAR or year > MAX_YEAR:
                skipped.append(info.filename)
                continue
            target = raw_dir / Path(info.filename).name
            if target.exists() and target.stat().st_size == info.file_size:
                saved[target.name] = info.file_size
                continue
            with archive.open(info) as src, target.open("wb") as dst:
                dst.write(src.read())
            saved[target.name] = info.file_size
    return saved, skipped


def discover_inputs(raw_dir: Path) -> dict[str, list[Path]]:
    files: dict[str, list[Path]] = {"atp": [], "wta": []}
    for path in sorted(raw_dir.glob("*.csv")) if raw_dir.exists() else []:
        name = path.name.lower()
        for tour in ("atp", "wta"):
            if name.startswith(f"{tour}_matches"):
                files[tour].append(path)
    return files


def read_matches(tour: str, paths: list[Path], players: dict[str, dict]) -> tuple[list[dict], dict]:
    seen: set[tuple] = set()
    rows: list[dict] = []
    stats = {"files": [p.name for p in paths], "duplicates": 0, "out_of_range": 0, "invalid": 0,
             "walkovers": 0, "retired": 0, "unclassified_surface": 0}
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as fh:
            for raw in csv.DictReader(fh):
                date_str = (raw.get("tourney_date") or "").strip()
                if not re.fullmatch(r"\d{8}", date_str):
                    stats["invalid"] += 1
                    continue
                year = int(date_str[:4])
                if year < MIN_YEAR or year > MAX_YEAR:
                    stats["out_of_range"] += 1
                    continue
                wid, lid = (raw.get("winner_id") or "").strip(), (raw.get("loser_id") or "").strip()
                if not wid or not lid:
                    stats["invalid"] += 1
                    continue
                score = (raw.get("score") or "").strip()
                # 去重键：同一年、同赛事、同 match_num；没有 match_num 时用双方与日期
                key = (raw.get("tourney_id"), raw.get("match_num") or f"{wid}-{lid}-{date_str}", score)
                if key in seen:
                    stats["duplicates"] += 1
                    continue
                seen.add(key)
                if score.upper() == "W/O":
                    stats["walkovers"] += 1
                    continue
                if re.match(r"^(RET|W/?O|DEF)", score.upper()):
                    stats["retired"] += 1
                surface = (raw.get("surface") or "").strip().title()
                if surface not in ("Hard", "Clay", "Grass", "Carpet"):
                    surface = ""
                    stats["unclassified_surface"] += 1
                wname = (raw.get("winner_name") or "").strip()
                lname = (raw.get("loser_name") or "").strip()
                rows.append({
                    "tour": tour,
                    "tid": (raw.get("tourney_id") or "").strip(),
                    "name": (raw.get("tourney_name") or "").strip(),
                    "surface": surface,
                    "level": (raw.get("tourney_level") or "").strip(),
                    "date": date_str,
                    "year": year,
                    "round": (raw.get("round") or "").strip(),
                    "match": (raw.get("match_num") or "").strip(),
                    "w": wid,
                    "wn": players.get(wid, {}).get("name") or wname,
                    "wioc": players.get(wid, {}).get("ioc") or (raw.get("winner_ioc") or "").strip(),
                    "wrk": (raw.get("winner_rank") or "").strip(),
                    "l": lid,
                    "ln": players.get(lid, {}).get("name") or lname,
                    "lioc": players.get(lid, {}).get("ioc") or (raw.get("loser_ioc") or "").strip(),
                    "lrk": (raw.get("loser_rank") or "").strip(),
                    "score": score,
                    "bf": (raw.get("best_of") or "").strip(),
                })
    rows.sort(key=lambda r: (r["date"], r["tid"], r["match"]))
    return rows, stats


# ---------------------------------------------------------------- 球员表
def load_players(tour: str) -> tuple[dict[str, dict], list[dict]]:
    """读取 atp_players.csv / wta_players.csv：player_id, first_name, last_name, hand, dob, ioc, height。

    用途有两个：给球员补一致的显示名与国籍；生成球员档案页需要的静态字段。
    """
    path = DATA / "raw" / f"{tour}_players.csv"
    players: dict[str, dict] = {}
    if not path.exists():
        print(f"[{tour}] 缺少 {path.name}，球员国籍与全名将回退到赛果文件中的字段")
        return players, []
    with path.open(encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            pid = (row.get("player_id") or "").strip()
            if not pid:
                continue
            first = (row.get("name_first") or "").strip()
            last = (row.get("name_last") or "").strip()
            name = " ".join(part for part in (first, last) if part)
            dob = (row.get("dob") or "").strip()
            players[pid] = {
                "id": pid,
                "name": name,
                "ioc": (row.get("ioc") or "").strip(),
                "hand": (row.get("hand") or "").strip(),
                "height": (row.get("height") or "").strip(),
                "born": dob,
            }
    return players, list(players.values())


# ---------------------------------------------------------------- 赛事目录
def load_catalogue() -> list[dict]:
    path = DATA / "event_catalogue.csv"
    if not path.exists():
        raise SystemExit("缺少 data/event_catalogue.csv，请先运行 python scripts/build_events.py")
    with path.open(encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))
    for row in rows:
        row["since"] = int(row["since"])
        row["until"] = int(row["until"])
        row["latitude"] = float(row["latitude"])
        row["longitude"] = float(row["longitude"])
        row["aliases"] = [a for a in (row.get("aliases") or "").split("|") if a]
        row["codes"] = [c for c in (row.get("codes") or "").split("|") if c]
        row["slam"] = row.get("slam") == "1"
    return rows


def match_catalogue(catalogue: list[dict], tour: str, name: str) -> dict | None:
    """按赛事名查目录。

    数据里存在 “Adelaide 1 / Adelaide 2”“Guadalajara 2” 这类同名不同周赛事的编号后缀，
    先去掉尾部编号再匹配。同名赛事分属两个巡回赛时（Beijing / Dubai / Doha / Tokyo …），规则是：
      1. 优先用与当前巡回赛同级别的条目（m* 对应 ATP，w* 对应 WTA）；
      2. 同巡回赛条目不存在时，才退回中性条目（大满贯/总决赛）；
      3. **绝不跨巡回赛退回**——否则 ATP 的 Adelaide 会继承 WTA 500 的级别。
    """
    key = norm(name)
    candidates = [row for row in catalogue if key == norm(row["tag"]) or key in row["aliases"]]
    if not candidates:
        stripped = re.sub(r"\s+\d{1,2}$", "", name).strip()
        if stripped and stripped != name:
            return match_catalogue(catalogue, tour, stripped)
        return None
    tour_prefix = "w" if tour == "wta" else "m"
    same_tour = [row for row in candidates if row["level"].startswith(tour_prefix)]
    if same_tour:
        return same_tour[0]
    neutral = [row for row in candidates if row["level"] in ("slam", "finals", "team")]
    return neutral[0] if neutral else None


def resolve_location(catalogue: list[dict], tour: str, name: str, year: int,
                     catalogue_row: dict | None) -> dict | None:
    if catalogue_row and tour == "atp" and norm(name) == "canada masters":
        # The ATP Canadian Open alternates between Toronto and Montreal; the rotation changed after 2019.
        toronto = year % 2 == 0 if year <= 2019 else year % 2 == 1
        city = "Toronto" if toronto else "Montreal"
        return next((row for row in catalogue if row["country"] == "Canada" and row["city"] == city),
                    catalogue_row)
    return catalogue_row


def classify(tour: str, raw_level: str, name: str, catalogue_row: dict | None, year: int) -> tuple[str, bool]:
    """返回 (level, is_primary)。"""
    fallback = "m250" if tour == "atp" else "w250"
    if TEAM_PATTERN.search(name) or raw_level == "D":
        return "team", True
    if norm(name) in SLAM_NAMES or raw_level == "G":
        return "slam", True
    if raw_level == "F" or FINALS_PATTERN.search(name):
        return "finals", True
    if tour == "wta" and year <= 2008 and raw_level in LEGACY_WTA:
        return "legacy", True
    if catalogue_row:
        # 目录可能是“过去的级别”（Hamburg 2000—2008 曾是 1000 赛），按年份修正
        level = catalogue_row["level"]
        if level == "m1000" and not (catalogue_row["since"] <= year <= catalogue_row["until"]):
            level = "m500" if tour == "atp" else "w500"
        if catalogue_row["level"] in LEVEL_RANK and level not in LEVEL_RANK:
            level = fallback
        return level, True
    if tour == "atp":
        if raw_level == "M":
            return "m1000", True
        if raw_level == "A":
            return "m250", True
        if raw_level in ("C", "S", "CH"):
            return "challenger", False
        return "other", False
    # WTA
    if raw_level == "PM":
        return "w1000", True
    if raw_level == "P":
        return "w500", True
    if raw_level == "I":
        return "w250", True
    if raw_level in LEGACY_WTA:
        # 旧分级 T1—T5 与今天的 1000/500 不可直接对照：只记录，不参与现代级别统计
        return "legacy", True
    if raw_level in ("CC", "W"):
        return "legacy", True
    if raw_level == "O":
        return "other", False
    if raw_level and raw_level[0].isdigit():
        return "challenger", False
    return "other", False


# ---------------------------------------------------------------- 构建
def build_tour(tour: str, paths: list[Path], catalogue: list[dict], players: dict[str, dict]) -> dict:
    if not paths:
        print(f"[{tour}] 没有找到原始文件，跳过")
        return {}
    rows, read_stats = read_matches(tour, paths, players)
    print(f"[{tour}] 读入 {len(rows):,} 场有效赛果（{len(read_stats['files'])} 个文件）")

    events: dict[str, dict] = {}
    unclassified: Counter = Counter()
    for row in rows:
        cat = match_catalogue(catalogue, tour, row["name"])
        location = resolve_location(catalogue, tour, row["name"], row["year"], cat)
        level, primary = classify(tour, row["level"], row["name"], cat, row["year"])
        if level in ("other", "challenger") and cat is None:
            unclassified[f"{row['name']}|{row['level']}"] += 1
        event_id = f"{tour}:{row['tid']}"
        event = events.get(event_id)
        if event is None:
            event = events[event_id] = {
                "id": event_id, "name": row["name"], "tour": tour, "level": level,
                "levels": set(), "surfaces": Counter(), "dates": [], "year": row["year"],
                "catalogue": cat["tag"] if cat else "", "location": location,
                "matches": [], "primary": primary,
            }
        event["levels"].add(level)
        if row["surface"]:
            event["surfaces"][row["surface"]] += 1
        event["dates"].append(row["date"])
        event["matches"].append(row)
        row["level"] = level

    # 同一赛事不同级别混用时（如级别改革年份），取出现最多的级别
    for event in events.values():
        if len(event["levels"]) > 1:
            event["level"] = Counter(m for m in event["matches"] for m in [event["level"]]).most_common(1)[0][0]
        event["dates"].sort()
        event["surface"] = event["surfaces"].most_common(1)[0][0] if event["surfaces"] else ""
        event["draw"] = len({frozenset((m["w"], m["l"])) for m in event["matches"]})

    # 写精简赛果
    matches_path = DATA / f"matches_{tour}.csv"
    with matches_path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["tid", "name", "level", "surface", "date", "year", "round", "w", "wn", "wioc", "wrk", "l", "ln", "lioc", "lrk", "score", "bf"])
        for row in rows:
            writer.writerow([row["tid"], row["name"], row["level"], row["surface"], row["date"], row["year"],
                             row["round"], row["w"], row["wn"], row["wioc"], row["wrk"], row["l"], row["ln"],
                             row["lioc"], row["lrk"], row["score"], row["bf"]])

    # 赛事目录 JSON
    catalogue_out = []
    cities: dict[str, dict] = {}
    for event in events.values():
        cat = next((c for c in catalogue if c["tag"] == event["catalogue"]), None)
        location = event["location"]
        entry = {
            "id": event["id"],
            "name": event["name"],
            "level": event["level"],
            "surface": event["surface"],
            "year": event["year"],
            "start": event["dates"][0],
            "end": event["dates"][-1],
            "draw": event["draw"],
            "matches": len(event["matches"]),
            "city": location["city"] if location else "",
            "country": location["country"] if location else "",
            "lat": location["latitude"] if location else None,
            "lon": location["longitude"] if location else None,
            "catalogue": event["catalogue"],
            "slam": bool(cat and cat["slam"]),
        }
        final = next((m for m in event["matches"] if m["round"] == "F"), None)
        entry["champion"] = final["wn"] if final else ""
        entry["runner_up"] = final["ln"] if final else ""
        entry["final_score"] = final["score"] if final else ""
        catalogue_out.append(entry)
        if entry["lat"] is not None:
            key = city_key(entry["city"], entry["country"])
            city = cities.setdefault(key, {
                "key": key, "city": entry["city"], "country": entry["country"],
                "lat": entry["lat"], "lon": entry["lon"], "events": [], "levels": Counter(),
            })
            if entry["year"] >= 2020:  # 城市卡片优先展示近年赛事
                city["events"].append(entry)
            city["levels"][entry["level"]] += 1

    for city in cities.values():
        city["levels"] = dict(city["levels"])
        city["events"].sort(key=lambda e: (e["year"], e["start"]), reverse=True)
        city["events"] = city["events"][:8]
    catalogue_out.sort(key=lambda e: (e["year"], e["name"]))

    out_path = DATA / f"catalogue_{tour}.json"
    out_path.write_text(json.dumps({"events": catalogue_out, "cities": list(cities.values())},
                                   ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # 球员档案：只保留有正式比赛记录且能在球员表中找到的球员，控制文件体积
    seen_ids = {r["w"] for r in rows} | {r["l"] for r in rows}
    titles = Counter(e["champion"] for e in catalogue_out if e["champion"])
    finals = Counter(e["runner_up"] for e in catalogue_out if e["runner_up"])
    profiles = [{**players[pid],
                 "titles": titles.get(players[pid]["name"], 0),
                 "finals": finals.get(players[pid]["name"], 0)}
                for pid in seen_ids if pid in players]
    profiles.sort(key=lambda p: (-p["titles"], p["name"]))
    profiles.sort(key=lambda p: (-p["titles"], p["name"]))
    (DATA / f"players_{tour}.json").write_text(
        json.dumps({"players": profiles}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    dates = [r["date"] for r in rows]
    by_year = Counter(r["year"] for r in rows)
    month_count = Counter(r["date"][:6] for r in rows)
    last_year = max(by_year)
    last_months = sorted(m for m in month_count if m.startswith(str(last_year)))
    last_match = max(dates)
    this_year = date.today().year
    missing_months = [f"{last_year}-{m:02d}" for m in range(int(last_match[4:6]) + 1, 13)]

    level_counts = Counter(r["level"] for r in rows)
    summary = {
        "tour": tour,
        "files": read_stats["files"],
        "coverage_start": min(dates),
        "coverage_end": last_match,
        "years": sorted(by_year),
        "matches_by_year": dict(sorted(by_year.items())),
        "last_year_months_present": [int(m[4:]) for m in last_months],
        "last_year_months_missing": missing_months,
        "this_year": this_year,
        "matches_by_level": {lv: level_counts.get(lv, 0) for lv in LEVEL_ORDER if level_counts.get(lv)},
        "duplicates_removed": read_stats["duplicates"],
        "retired_included": read_stats["retired"],
        "walkovers_excluded": read_stats["walkovers"],
        "events": len(catalogue_out),
        "events_located": sum(1 for e in catalogue_out if e["lat"] is not None),
    }
    print(f"[{tour}] 覆盖 {summary['coverage_start']}—{summary['coverage_end']}，"
          f"{summary['events']} 个赛事，{summary['events_located']} 个已定位；"
          f"缺口月份 {summary['last_year_months_missing']}")
    if unclassified:
        summary["unclassified_events"] = [{"name": k.split("|")[0], "raw_level": k.split("|")[1], "matches": v}
                                          for k, v in unclassified.most_common(20)]
        print(f"[{tour}] 未分级赛事 {len(unclassified)} 个，前 5：{[k for k, _ in unclassified.most_common(5)]}")
    return summary


# ---------------------------------------------------------------- 主流程
def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw-dir", default=str(RAW), help="原始年度 CSV 目录")
    parser.add_argument("--archive", default=str(ROOT / "tennis-sackmann-archive-main.zip"),
                        help="Aneeshers 归档 zip；存在时自动解压年度赛果到 data/raw/")
    args = parser.parse_args()
    raw_dir = Path(args.raw_dir)
    raw_dir.mkdir(parents=True, exist_ok=True)

    archive = Path(args.archive)
    if archive.exists():
        saved, skipped = extract_archive(archive)
        print(f"已从 {archive.name} 解压 {len(saved)} 个年度赛果文件到 {raw_dir}（跳过 {len(skipped)} 个非年度文件）")

    inputs = discover_inputs(raw_dir)
    if not inputs["atp"] and not inputs["wta"]:
        raise SystemExit(f"{raw_dir} 下没有找到 atp_matches_*.csv / wta_matches_*.csv，请先把归档放进项目目录。")
    catalogue = load_catalogue()
    print(f"赛事目录 {len(catalogue)} 项；ATP 文件 {len(inputs['atp'])} 个，WTA 文件 {len(inputs['wta'])} 个")
    manifest = {"built_at": datetime.now().isoformat(timespec="seconds"), "tours": {}}
    for tour in ("atp", "wta"):
        players, _ = load_players(tour)
        print(f"[{tour}] 球员表 {len(players):,} 人")
        summary = build_tour(tour, inputs[tour], catalogue, players)
        if summary:
            summary["player_table"] = len(players)
            manifest["tours"][tour] = summary
    (DATA / "data_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print("已写出 data/data_manifest.json")


if __name__ == "__main__":
    main()
