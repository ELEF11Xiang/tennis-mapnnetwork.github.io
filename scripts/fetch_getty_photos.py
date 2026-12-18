#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按球员名单到 Getty Images 搜索并下载球员照片（课程项目示意图）。

数据源（默认读排名/unique_players.csv；也可用 --xlsx 读 atp排名.xlsx 的 Sheet1/Sheet2）：
    python scripts/fetch_getty_photos.py                 # 以 排名/unique_players.csv 为名单抓取
    python scripts/fetch_getty_photos.py --xlsx          # 以 atp排名.xlsx 为名单抓取
    python scripts/fetch_getty_photos.py --limit 5       # 只处理前 5 个，便于调试
    python scripts/fetch_getty_photos.py --force         # 已有照片也重新抓取
    python scripts/fetch_getty_photos.py --csv 其他.csv  # 指定 CSV（第一列/player_name 列）

流程：
1. 打开 www.gettyimages.<tld>/photos/<slug>（使用可访问的地区域名，例如 .ae / .dk / .ie / .com.au）；
2. 解析搜索结果中的 asset 块（data-asset-id + alt 描述 + 签名图片 URL）；
3. 按规则评分选取最合适的单人照：标题/alt 包含球员全名、尽量不是比赛合影/两位球员；
4. 用签名 URL 下载缩略图（s=612x612），保存为 images/players/<slug>.jpg；
5. 写 images/players/manifest.json，记录 球员 → 文件、Getty 资产 ID、标题、来源 URL、下载时间。

注意：Getty 图片受版权保护。这里仅下载用于课程项目的示意缩略图（低分辨率），并保留来源记录；
若需公开传播，请从 Getty 获取正式授权或改用自由授权图片。
"""
from __future__ import annotations

import argparse
import csv
import html as htmllib
import json
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RANKING_CSV = ROOT / "排名" / "unique_players.csv"
XLSX = ROOT / "atp排名.xlsx"
OUT_DIR = ROOT / "images" / "players"
MANIFEST = OUT_DIR / "manifest.json"
GETTY_HOSTS = ["www.gettyimages.ae", "www.gettyimages.dk", "www.gettyimages.ie", "www.gettyimages.com.au"]
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")


def slugify(name: str) -> str:
    s = unicodedata.normalize("NFKD", name or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.lower().replace("'", "").replace("’", "")
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


def read_csv_players(csv_path: Path) -> list[dict]:
    """读取球员名单 CSV：优先 player_name 列，否则第一列。"""
    with csv_path.open(encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        field = None
        headers = [h.strip() for h in (reader.fieldnames or [])]
        for candidate in ("player_name", "name", "player", "姓名"):
            for h in headers:
                if h.lower() == candidate.lower():
                    field = h
                    break
            if field:
                break
        rows = []
        if field:
            for row in reader:
                value = (row.get(field) or "").strip()
                if value:
                    rows.append({"name": value, "slug": slugify(value), "tour": "", "sheet": "", "rank": ""})
        else:
            fh.seek(0)
            for row in csv.reader(fh):
                if not row:
                    continue
                value = (row[0] or "").strip()
                if value and value.lower() not in ("player_name", "name"):
                    rows.append({"name": value, "slug": slugify(value), "tour": "", "sheet": "", "rank": ""})
    return rows


def infer_tour(name: str, wta_names: set[str] | None = None) -> str:
    if wta_names and name in wta_names:
        return "wta"
    return "atp"


def read_players(sheets: list[int]) -> list[dict]:
    """读取 atp排名.xlsx 的 Sheet1/Sheet2：排名 + 球员名（--xlsx 模式）。"""
    try:
        import openpyxl
    except ImportError:
        sys.exit("需要 openpyxl：python -m pip install openpyxl")
    wb = openpyxl.load_workbook(XLSX, data_only=True)
    out = []
    for index in sheets:
        ws = wb.worksheets[index - 1]
        for row in ws.iter_rows(min_row=2, values_only=True):
            if not row or not row[1]:
                continue
            out.append({
                "sheet": f"Sheet{index}", "tour": "atp" if index == 1 else "wta",
                "rank": row[0], "name": str(row[1]).strip(), "slug": slugify(str(row[1])),
            })
    return out


def dedupe_players(players: list[dict]) -> list[dict]:
    seen, out = set(), []
    for p in players:
        if p["slug"] in seen:
            continue
        seen.add(p["slug"])
        out.append(p)
    return out


def http_get(url: str, referer: str = "", timeout: int = 30) -> bytes:
    headers = {"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9",
               "Accept": "text/html,application/xhtml+xml,image/avif,image/webp,*/*;q=0.8"}
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
    return urllib.request.urlopen(req, timeout=timeout).read()


def fetch_search_html(name: str) -> tuple[str, str] | tuple[None, None]:
    """在可访问的 Getty 域名上搜索球员，返回 (html, host)。"""
    slug = slugify(name)
    last_err = ""
    for host in GETTY_HOSTS:
        url = f"https://{host}/photos/{slug}?assettype=image&family=editorial&sort=mostpopular"
        try:
            html = http_get(url).decode("utf-8", "ignore")
            if "media.gettyimages.com" in html:
                return html, host
        except Exception as error:  # 换下一个域名
            last_err = repr(error)[:120]
    print(f"  [warn] 搜索失败 {name}: {last_err}", file=sys.stderr)
    return None, None


def parse_assets(html: str) -> list[dict]:
    """从搜索页解析 asset 条目：asset id、alt 描述、缩略图 URL（签名）。"""
    assets = []
    chunks = re.split(r'data-asset-id="(\d+)"', html)
    for i in range(1, len(chunks), 2):
        asset_id = chunks[i]
        block = chunks[i + 1] if i + 1 < len(chunks) else ""
        block = block[:12000]  # 限制单块长度，避免跨块
        alt_match = re.search(r'alt="([^"]{4,400})"', block)
        alt = htmllib.unescape(alt_match.group(1)) if alt_match else ""
        urls = [htmllib.unescape(u) for u in re.findall(r'https://media\.gettyimages\.com/[^"\'\\ ]+', block)]
        signed = [u for u in urls if "c=" in u]
        if not signed:
            continue
        pick = next((u for u in signed if "s=612x612" in u), None) or next((u for u in signed if "s=1024x1024" in u), None) or signed[0]
        assets.append({"id": asset_id, "alt": alt, "thumb": pick, "urls": signed[:3]})
    seen = {}
    for a in assets:
        if a["id"] not in seen or (a["alt"] and not seen[a["id"]]["alt"]):
            seen[a["id"]] = a
    return list(seen.values())


def score_asset(asset: dict, name: str) -> float:
    """给候选照片打分：优先球场上的单人比赛照，强烈惩罚红毯 / 颁奖 / 访谈 / 合影类。"""
    alt = asset.get("alt", "").lower()
    full = name.lower()
    parts = [p for p in re.split(r"\s+", full) if len(p) > 2]
    score = 0.0
    if full in alt:
        score += 4
    elif parts and all(p in alt for p in parts):
        score += 2.5
    else:
        score -= 3
    # 比赛场景关键词：网球赛事、轮次、场地、击球
    on_court = re.search(r"\b(tennis|atp|wta|open|wimbledon|roland|garros|us open|australian open|grand slam|match|round|singles|doubles|final|semi|serve|serves|forehand|backhand|volley|rally|return|baseline|net|point|set|game|plays|court|championship)\b", alt)
    if on_court:
        score += 2.5
    # 其他运动 / 高尔夫 / 活动出席 / 杂志拍摄：与“网球赛场照”无关
    if re.search(r"\b(golf|golfer|green|pga|pro-am|pro am|dunhill|alpine|ski|snowboard|football|basketball|baseball|soccer|rugby|boxing|f1|formula|racing)\b", alt):
        score -= 6
    if re.search(r"\b(attends?|attending|is seen|seen at|seen on|photographed|photo shoot|cosmopolitan|magazine|cover|launch|gala|luncheon|dinner|party|concert|event|festival|screening|premiere|sighting|introduces?|induction|hall of fame|ceremony|jersey|receives|awarded|honou?red?|congratulat\w*|in attendance|pictured|from the stands|looks on from|la ?liga|basketball|nba|nfl|mlb)\b", alt):
        score -= 4
    if re.search(r"\b(kids?\s*day|arthur ashe kids|arena spectacular|sneakers?|shoes?)\b", alt):
        score -= 5
    if re.search(r"\b(match|round|final|semi|serve|serves|forehand|backhand|volley|rally|return|returns|plays|played|championship|title|defeated|leaves the court|point|winning a point|wins the point)\b", alt):
        score += 1.5
    # 非比赛场景：红毯、颁奖礼、访谈、发布会、时尚活动、晚宴、合影、看台
    off_court = re.search(r"\b(red carpet|royal box|summit|onstage|speaks|speak|panel|interview|press conference|press|fashion week|premiere|launch|luncheon|gala|awards?|ceremony|dinner|party|event|conference|forum|audience|spectators?|crowd|box|stand|pre-match|practice|practis|training|autograph|signing|book|exhibition|celebrity|sighting|portrait|photo shoot|poses for|pose for|poses at|poses with|poses during|poses following|poses in|poses on|poses after|poses before|kiss|kisses|embraces|shakes hands|hands|hands\b|hugs|net)\b", alt)
    if off_court:
        score -= 4
    # “X of Y” 命名主角：alt 里第一个出现的名字是别人（desc 以另一名球员开头）——说明画面主角可能不是搜索对象
    first_name = re.match(r"^([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)", alt)
    if first_name and full.split()[0] not in first_name.group(1).lower() and (name.split()[-1].lower() not in first_name.group(1).lower()):
        score -= 7
    # alt 开头就是搜索对象的名字（如 “Serena Williams ...”）优先，画面主角确定
    if alt.startswith(full.split()[0].lower()) or alt.startswith(name.split()[-1].lower()):
        score += 2
    two_player = re.search(r"\b(against|vs|versus|defeats?|beats?|ties?|over|and)\b", alt)
    if not two_player:
        score += 2.5
    else:
        score -= 1.5
    if re.search(r"\b(double|doubles|team|composite|illustration|collage|graphic|cut ?out)\b", alt):
        score -= 2
    if re.search(r"\b(celebrat|celebrates|reacts?|looks on|smil|smiles|victory)\b", alt):
        score += 1.0
    if re.search(r"\b(wife|husband|partner|friend|family|with her|with his|with his wife|next to|girlfriend|boyfriend)\b", alt):
        score -= 2
    if "s=612x612" in asset.get("thumb", ""):
        score += 0.5
    return score


def download_image(asset: dict, host: str, target: Path) -> bool:
    """下载选中的缩略图。"""
    for url in [asset["thumb"], *asset.get("urls", [])]:
        try:
            data = http_get(url, referer=f"https://{host}/")
            if data[:3] == b"\xff\xd8\xff" or data[:8] == b"\x89PNG\r\n\x1a\n":
                target.write_bytes(data)
                return True
        except Exception:
            continue
    return False


def load_manifest() -> dict:
    if MANIFEST.exists():
        try:
            return json.loads(MANIFEST.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"_note": "Getty Images 球员照片下载清单（仅课程示意用；图片版权归 Getty 与摄影者所有）。", "players": {}}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 个球员")
    parser.add_argument("--force", action="store_true", help="已下载的球员也重新抓取")
    parser.add_argument("--sheet", type=int, default=0, help="xlsx 模式：只处理 Sheet1 或 Sheet2")
    parser.add_argument("--xlsx", action="store_true", help="改用 atp排名.xlsx 的 Sheet1/Sheet2 作为名单")
    parser.add_argument("--csv", default="", help="指定球员名单 CSV（默认 排名/unique_players.csv）")
    parser.add_argument("--sleep", type=float, default=1.0, help="每次请求间隔秒数")
    args = parser.parse_args()

    if args.xlsx:
        players = read_players([args.sheet] if args.sheet else [1, 2])
    else:
        csv_path = Path(args.csv) if args.csv else RANKING_CSV
        if not csv_path.exists():
            sys.exit(f"找不到名单文件：{csv_path}")
        players = read_csv_players(csv_path)
    players = dedupe_players(players)
    if args.limit:
        players = players[:args.limit]
    print(f"名单 {len(players)} 人（来源：{'atp排名.xlsx' if args.xlsx else (args.csv or RANKING_CSV)}）")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    manifest = load_manifest()
    manifest.setdefault("players", {})

    done = 0
    skipped = 0
    failed = []
    for index, player in enumerate(players, 1):
        name = player["name"]
        slug = player["slug"]
        target = OUT_DIR / f"{slug}.jpg"
        if target.exists() and not args.force:
            print(f"[{index}/{len(players)}] skip {name} (已有 {target.name})")
            skipped += 1
            continue
        html, host = fetch_search_html(name)
        if not html:
            failed.append(name)
            continue
        assets = parse_assets(html)
        if not assets:
            print(f"[{index}/{len(players)}] {name}: 无候选结果")
            failed.append(name)
            time.sleep(args.sleep)
            continue
        ranked = sorted(assets, key=lambda a: -score_asset(a, name))
        chosen = ranked[0]
        ok = download_image(chosen, host, target)
        if not ok:
            for alt_asset in ranked[1:4]:
                if download_image(alt_asset, host, target):
                    chosen = alt_asset
                    ok = True
                    break
        if not ok:
            print(f"[{index}/{len(players)}] {name}: 下载失败")
            failed.append(name)
            time.sleep(args.sleep)
            continue
        done += 1
        manifest["players"][slug] = {
            "name": name, "tour": player.get("tour", ""), "sheet": player.get("sheet", ""),
            "rank": player.get("rank", ""),
            "file": f"images/players/{slug}.jpg",
            "getty_asset_id": chosen["id"], "alt": chosen["alt"],
            "source_url": f"https://{host}/photos/{slug}",
            "downloaded_at": datetime.now().isoformat(timespec="seconds"),
        }
        MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[{index}/{len(players)}] OK {name} -> {target.name} (asset {chosen['id']})")
        time.sleep(args.sleep)

    print(f"\n完成：新下载 {done}，跳过 {skipped}，失败 {len(failed)}")
    if failed:
        print("失败名单：", "、".join(failed))


if __name__ == "__main__":
    main()
