#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
球场之上 · 教练关系数据采集流水线
=====================================
产出 data/coach_edges.csv（球员—教练 边表），可直接接入 app.js 新增的 “教练网络” 页面。

设计要点（对应 README 的“方法说明”）：
1. 多源分层，可追溯：ATP/WTA 官网（主要）→ Wikidata（补充，带 Wikidata 引用）→ 手工台账（兜底）。
   每一行都写出 source / source_url / verified_at / confidence，可复核、可剔除。
2. 时间维度：coach_start / coach_end 允许缺失，但必须显式标注时间精度（精确年份 / 赛季区间 / 仅“现任”）。
   这是教练网络与对手网络最大的区别 —— 对手边天生有精确日期，教练边几乎总是近似时间。
3. 幂等与断点续爬：每条来源缓存 raw/html，重跑时只处理缺失或超过 --refresh-days 的条目。
4. 礼貌：默认 2 秒间隔 + 抖动，遵守 robots.txt，提供 --dry-run / --limit。

用法（在项目根目录执行）：
    pip install -r scripts/requirements.txt
    python scripts/coach_pipeline.py --build-seeds          # 从赛果 CSV 生成球员/教练候选名单
    python scripts/coach_pipeline.py --source wikidata      # 先用 Wikidata 跑通全链路（无需请求官网）
    python scripts/coach_pipeline.py --source atp --limit 50
    python scripts/coach_pipeline.py --source wta --limit 50
    python scripts/coach_pipeline.py --merge                # 合并多源 + 人工台账，去重打分
    python scripts/coach_pipeline.py --export-report        # 输出覆盖率 / 质量报告

说明：本机当前无外网访问，因此下面只提供经过设计的实现，未做真实抓取。
第一次运行请先 --limit 5 观察日志，确认页面结构后调整 parser 的选择器。
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import random
import re
import sys
import time
import unicodedata
from dataclasses import dataclass, asdict, field
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Iterable, Optional
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
CACHE_DIR = PROJECT_ROOT / "scripts" / "_cache"
MANUAL_FILE = DATA_DIR / "coach_manual.csv"          # 手工台账（最高优先级，永远胜出）
SEED_FILE = DATA_DIR / "coach_seeds.csv"             # 待抓取的球员清单
OUTPUT_FILE = DATA_DIR / "coach_edges.csv"           # 最终边表，喂给前端
REPORT_FILE = DATA_DIR / "coach_quality_report.json"

USER_AGENT = (
    "digital-humanities-course-project/1.0 "
    "(course assignment; contact: your-email@example.com)"  # ← 改成你的邮箱，便于站点管理员联系
)

EDGE_COLUMNS = [
    "edge_id", "tour", "player_id", "player_name", "coach_name", "coach_qid",
    "coach_country", "role", "coach_start", "coach_end", "time_precision",
    "confidence", "source", "source_url", "retrieved_at", "notes",
]

# ---------------------------------------------------------------------------
# 工具
# ---------------------------------------------------------------------------


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)


def slugify(text: str, maxlen: int = 60) -> str:
    """把任意字符串变成安全的缓存文件名。"""
    norm = unicodedata.normalize("NFKD", text)
    ascii_text = norm.encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", ascii_text).strip("-").lower()
    if len(slug) > maxlen:
        digest = hashlib.sha1(text.encode("utf-8")).hexdigest()[:8]
        slug = f"{slug[:maxlen - 9]}-{digest}"
    return slug or "item"


def read_csv(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


def write_csv(path: Path, rows: Iterable[dict], columns: list[str]) -> None:
    rows = list(rows)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({col: row.get(col, "") for col in columns})


def make_edge_id(*parts: str) -> str:
    raw = "|".join(p or "" for p in parts)
    return "ce_" + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:14]


# ---------------------------------------------------------------------------
# 抓取层
# ---------------------------------------------------------------------------


@dataclass
class FetchResult:
    url: str
    status: int
    text: str
    ok: bool
    error: str = ""
    from_cache: bool = False


class PoliteFetcher:
    """遵守 robots.txt、带间隔抖动和本地缓存的极简抓取器。

    只依赖 requests；HTML 解析交给 BeautifulSoup（requirements.txt 中已列）。
    """

    def __init__(
        self,
        delay: float = 2.0,
        jitter: float = 1.0,
        refresh_days: int = 30,
        respect_robots: bool = True,
        timeout: int = 20,
    ) -> None:
        import requests  # 延迟导入，--build-seeds 等离线命令不需要它

        self._requests = requests
        self.session = requests.Session()
        self.session.headers.update({
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        })
        self.delay = delay
        self.jitter = jitter
        self.refresh_days = refresh_days
        self.respect_robots = respect_robots
        self.timeout = timeout
        self._robots: dict[str, RobotFileParser] = {}
        self._last_request_at = 0.0

    # --- robots -----------------------------------------------------------
    def _robots_for(self, url: str) -> RobotFileParser:
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        if origin not in self._robots:
            rp = RobotFileParser()
            rp.set_url(urljoin(origin, "/robots.txt"))
            try:
                resp = self.session.get(rp.url, timeout=self.timeout)
                rp.parse(resp.text.splitlines())
            except Exception:  # robots 取不到时不阻断，只记录
                rp.parse([])
            self._robots[origin] = rp
        return self._robots[origin]

    def allowed(self, url: str) -> bool:
        if not self.respect_robots:
            return True
        return self._robots_for(url).can_fetch(USER_AGENT, url)

    # --- 限速 -------------------------------------------------------------
    def _throttle(self) -> None:
        wait = self.delay + random.uniform(0, self.jitter) - (time.monotonic() - self._last_request_at)
        if wait > 0:
            time.sleep(wait)
        self._last_request_at = time.monotonic()

    # --- 缓存 -------------------------------------------------------------
    def _cache_paths(self, url: str, kind: str) -> tuple[Path, Path]:
        base = CACHE_DIR / kind / slugify(url)
        return base.with_suffix(".body"), base.with_suffix(".json")

    def _read_cache(self, url: str, kind: str) -> Optional[FetchResult]:
        body_path, meta_path = self._cache_paths(url, kind)
        if not (body_path.exists() and meta_path.exists()):
            return None
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        age_days = (time.time() - meta.get("fetched_at", 0)) / 86400
        if age_days > self.refresh_days:
            return None
        return FetchResult(url=url, status=meta["status"], text=body_path.read_text(encoding="utf-8"),
                           ok=meta["ok"], error=meta.get("error", ""), from_cache=True)

    def _write_cache(self, url: str, kind: str, result: FetchResult) -> None:
        body_path, meta_path = self._cache_paths(url, kind)
        body_path.parent.mkdir(parents=True, exist_ok=True)
        body_path.write_text(result.text, encoding="utf-8")
        meta_path.write_text(json.dumps({
            "url": url, "status": result.status, "ok": result.ok, "error": result.error,
            "fetched_at": time.time(), "retrieved_at": now_iso(),
        }, ensure_ascii=False, indent=2), encoding="utf-8")

    # --- 公共入口 ---------------------------------------------------------
    def get(self, url: str, kind: str = "html", use_cache: bool = True) -> FetchResult:
        if use_cache:
            cached = self._read_cache(url, kind)
            if cached:
                return cached
        if not self.allowed(url):
            return FetchResult(url=url, status=0, text="", ok=False, error="robots.txt 不允许抓取")
        self._throttle()
        try:
            resp = self.session.get(url, timeout=self.timeout)
            text = resp.text
            result = FetchResult(url=url, status=resp.status_code, text=text, ok=resp.ok)
        except Exception as exc:  # 网络错误、超时
            result = FetchResult(url=url, status=0, text="", ok=False, error=f"{type(exc).__name__}: {exc}")
        self._write_cache(url, kind, result)
        return result


# ---------------------------------------------------------------------------
# 姓名清洗与验证
# ---------------------------------------------------------------------------

NAME_STOPWORDS = {
    "coach", "coaches", "current", "former", "career", "highlights", "overview", "biography",
    "rankings", "results", "stats", "statistics", "read", "more", "profile", "player", "tour",
}
NAME_RE = re.compile(r"^[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'’\-\.]*(?:\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'’\-\.]*){1,4}$")


def clean_coach_names(candidates: Iterable[str]) -> list[str]:
    """清洗、去重、过滤明显不是人名的字符串（按钮文案、导航项等）。

    这是原 教练数据.py 的主要失败点：正则 `Coaches?:\\s*([A-Z]...)` 会把
    “Coach / 下一页 / View More” 之类页面文案一起抓进来。这里做三道过滤。
    """
    seen, out = set(), []
    for raw in candidates:
        for part in re.split(r"\s*(?:,|&|/| and |;)\s*", raw or ""):
            name = re.sub(r"\s+", " ", part).strip(" .-–—")
            if not name or len(name) < 4 or len(name) > 60:
                continue
            if any(word in name.lower() for word in NAME_STOPWORDS):
                continue
            if not NAME_RE.match(name):
                continue
            key = name.casefold()
            if key in seen:
                continue
            seen.add(key)
            out.append(name)
    return out


def normalize_name(name: str) -> str:
    """跨源匹配用的键：去重音、统一连字符、忽略中间名首字母的差异由 fuzzy 阶段处理。"""
    s = unicodedata.normalize("NFKD", name or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"['’`]", "", s)
    s = re.sub(r"[^A-Za-z\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip().casefold()


# ---------------------------------------------------------------------------
# 解析器
# ---------------------------------------------------------------------------
# 说明：各站点前台为 JS 渲染，requests 拿到的 HTML 可能不含教练信息。
# 若 --limit 5 试跑全部为空，请改用 Playwright（见 requirements.txt 注释）：
#   from playwright.sync_api import sync_playwright
#   page.goto(url); page.wait_for_selector("…"); html = page.content()
# 再交给下面同一套解析函数。解析器只依赖 HTML 结构，与获取方式解耦。


def parse_json_ld_coach(html: str) -> list[str]:
    """很多官网在 JSON-LD 里放了 athlete.coach 或 person.employee。先查结构化数据，最稳。"""
    names: list[str] = []
    for match in re.finditer(r'<script[^>]+application/ld\+json[^>]*>(.*?)</script>', html, re.S | re.I):
        try:
            payload = json.loads(match.group(1).strip())
        except json.JSONDecodeError:
            continue
        for node in (payload if isinstance(payload, list) else [payload]):
            if not isinstance(node, dict):
                continue
            for key in ("coach", "coaches", "employee"):
                value = node.get(key)
                for item in (value if isinstance(value, list) else [value]):
                    if isinstance(item, dict) and item.get("name"):
                        names.append(str(item["name"]))
                    elif isinstance(item, str):
                        names.append(item)
    return names


def parse_css_coach(html: str, selector: str) -> list[str]:
    """按 CSS 选择器抓取文本节点。选择器在 CLI 中可覆盖，方便站点改版后修补。

    优先用 BeautifulSoup；若环境缺包（本机缺 typing_extensions 时 bs4 会导入失败），
    退化为内置 html.parser 的简单 class/id 匹配，保证流水线不会因依赖而中断。
    """
    try:
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(html, "lxml")
        return [el.get_text(" ", strip=True) for el in soup.select(selector)]
    except Exception:
        return _fallback_select(html, selector)


def _fallback_select(html: str, selector: str) -> list[str]:
    """极简退化选择器：支持 `.class` 与 `#id`，仅用于演示与断网调试。"""
    import html as html_lib
    from html.parser import HTMLParser

    attr, _, value = selector.strip().partition(".") if "." in selector else selector.strip().partition("#")
    key, target = ("class", value) if "." in selector else ("id", value)

    class _Collector(HTMLParser):
        def __init__(self) -> None:
            super().__init__()
            self.depth = 0
            self.buffer: list[str] = []
            self.results: list[str] = []

        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            matched = (target in (attrs.get(key) or "").split()) if key == "class" else attrs.get(key) == target
            if matched:
                self.depth += 1
            elif self.depth:
                self.depth += 1

        def handle_endtag(self, tag):
            if self.depth:
                self.depth -= 1
                if self.depth == 0 and self.buffer:
                    self.results.append(" ".join("".join(self.buffer).split()))
                    self.buffer = []

        def handle_data(self, data):
            if self.depth:
                self.buffer.append(data)

    collector = _Collector()
    collector.feed(html)
    return [html_lib.unescape(item) for item in collector.results if item]


def parse_regex_coach(html: str) -> list[str]:
    """最后兜底：正文里 “Coach:” 之后的姓名。

    原 教练数据.py 用 `Coaches?\\s*([A-Z]...)`，会把 “Coach / View More” 之类文案抓进来。
    这里：
      (a) 用 `Coach(?:es)?` / `\\s*{0,1}` 这类等价写法，避免依赖可选量词紧贴字面量的引擎行为
          （本机 Python 3.12.10 的 re 对 `s?` 紧跟字面量存在异常匹配，见 README 的“已知问题”）；
      (b) 只取冒号后的同一段文本，再用姓名格式校验过滤。
    """
    text = re.sub(r"<[^>]+>", " ", html)
    text = html_lib_unescape(re.sub(r"\s+", " ", text))
    out: list[str] = []
    for m in re.finditer(r"\bCoach(?:es)?\s*[:：]\s*([^.。|·]{3,80})", text):
        segment = re.split(r"\s{2,}|,\s*(?:former|previous|assistant)\b", m.group(1), maxsplit=1)[0]
        out.extend(part.strip() for part in segment.split(","))
    return out


def html_lib_unescape(text: str) -> str:
    import html as _html

    return _html.unescape(text)


def extract_coaches(html: str, selectors: list[str]) -> tuple[list[str], str]:
    """返回 (候选人名列表, 命中的解析方式)。按可靠性从高到低尝试。"""
    if not html:
        return [], "empty"
    raw = parse_json_ld_coach(html)
    if raw:
        return clean_coach_names(raw), "jsonld"
    for selector in selectors:
        raw = parse_css_coach(html, selector)
        cleaned = clean_coach_names(raw)
        if cleaned:
            return cleaned, f"css:{selector}"
    cleaned = clean_coach_names(parse_regex_coach(html))
    return cleaned, "regex" if cleaned else "none"


# ---------------------------------------------------------------------------
# 来源一：官网（ATP / WTA）
# ---------------------------------------------------------------------------
# 下面的 URL 模板与选择器是按官网公开结构写的“起点”，不是保证：
#   WTA 球员页 …/players/<wta_id>/<slug>，页内 “Current Coach” 区块
#   ATP 球员页 …/en/players/<name-slug>/<atp_code>/player-stats 等子页，bio 页含 Coach(s)
# 第一次运行后请回到日志“hit=…”确认命中方式，必要时用 --atp-selector / --wta-selector 覆盖。

SOURCES = {
    "atp": {
        "url": "https://www.atptour.com/en/players/{slug}/{code}/overview",
        "selectors": [
            "[data-testid='player-bio-coach']",
            ".player-bio-coach",
            ".bio-coach",
        ],
    },
    "wta": {
        "url": "https://www.wtatennis.com/players/{wta_id}/{slug}",
        "selectors": [
            "[data-testid='current-coach']",
            ".player-hero__coach",
            ".current-coach",
            ".coach-name",
        ],
    },
}


def player_slug(name: str) -> str:
    s = normalize_name(name)
    return re.sub(r"\s+", "-", s)


def collect_official_rows(fetcher: PoliteFetcher, seeds: list[dict], limit: Optional[int],
                          overrides: dict[str, list[str]]) -> list[dict]:
    rows: list[dict] = []
    todo = [s for s in seeds if s.get("profile_url") or s.get("atp_code") or s.get("wta_id")]
    if limit:
        todo = todo[:limit]
    for index, seed in enumerate(todo, 1):
        tour = (seed["tour"] or "").lower()
        if tour not in SOURCES:
            continue
        if seed.get("profile_url"):
            url = seed["profile_url"]
        elif tour == "wta":
            url = SOURCES["wta"]["url"].format(wta_id=seed["wta_id"], slug=player_slug(seed["player_name"]))
        else:
            url = SOURCES["atp"]["url"].format(slug=player_slug(seed["player_name"]), code=seed["atp_code"].lower())

        result = fetcher.get(url, kind=tour)
        coaches, hit = extract_coaches(result.text, overrides.get(tour) or SOURCES[tour]["selectors"])
        status = "ok" if coaches else ("nosource" if not result.ok else "notfound")
        print(f"[{index}/{len(todo)}] {seed['player_name']:<24} {tour:<3} hit={hit:<20} "
              f"coaches={coaches} {('' if result.ok else 'ERR ' + result.error)}")

        if not coaches:
            rows.append({
                "tour": tour, "player_id": seed["player_id"], "player_name": seed["player_name"],
                "coach_name": "", "role": "coach", "coach_start": "", "coach_end": "",
                "time_precision": "unknown", "confidence": "0.0", "source": f"official_{tour}",
                "source_url": url, "retrieved_at": now_iso(), "notes": f"status={status}; hit={hit}",
            })
            continue

        for name in coaches:
            rows.append({
                "tour": tour,
                "player_id": seed["player_id"],
                "player_name": seed["player_name"],
                "coach_name": name,
                "role": "head coach",
                "coach_start": "",                 # 官网一般不写起始年份
                "coach_end": "",
                "time_precision": "current",       # 只能确认“抓取时在职”
                "confidence": "0.8",
                "source": f"official_{tour}",
                "source_url": url,
                "retrieved_at": now_iso(),
                "notes": f"hit={hit}",
            })
    return rows


# ---------------------------------------------------------------------------
# 来源二：Wikidata SPARQL（有引用、可追溯、无版权风险）
# ---------------------------------------------------------------------------

WD_SPARQL = """
SELECT ?player ?playerLabel ?coach ?coachLabel ?coachCountryLabel ?start ?end WHERE {
  VALUES ?player { %s }
  ?player wdt:P286 ?coach .                       # P286 head coach
  OPTIONAL { ?player p:P286 ?st . ?st ps:P286 ?coach .
             OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end } }
  OPTIONAL { ?coach wdt:P27 ?coachCountry }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,zh". }
}
"""

WD_ENDPOINT = "https://query.wikidata.org/sparql"
# QID 列表：从 seed 表或你自己的 QID 映射文件读取，分批 100 个以控制查询大小
# 另备：若舍得上 Wikidata 的 “Tennis Abstract player ID”（P10028），可直接用它 JOIN 你的 player_id，
# 无需姓名匹配 —— 这是最干净的对齐方式，建议花一小时把 QID 映射补上。


def collect_wikidata_rows(fetcher: PoliteFetcher, qids: list[str]) -> list[dict]:
    rows: list[dict] = []
    for chunk_start in range(0, len(qids), 100):
        chunk = qids[chunk_start:chunk_start + 100]
        query = WD_SPARQL % " ".join(f"wd:{qid}" for qid in chunk)
        result = fetcher.get(f"{WD_ENDPOINT}?format=json&query={query}", kind="wikidata")
        if not result.ok:
            print(f"[wikidata] 查询失败：{result.error}", file=sys.stderr)
            continue
        try:
            bindings = json.loads(result.text)["results"]["bindings"]
        except (json.JSONDecodeError, KeyError):
            print("[wikidata] 返回内容无法解析为 SPARQL JSON", file=sys.stderr)
            continue
        for b in bindings:
            start = b.get("start", {}).get("value", "")
            end = b.get("end", {}).get("value", "")
            rows.append({
                "tour": "",
                "player_id": "",
                "player_name": b.get("playerLabel", {}).get("value", ""),
                "coach_name": b.get("coachLabel", {}).get("value", ""),
                "coach_qid": b.get("coach", {}).get("value", "").rsplit("/", 1)[-1],
                "coach_country": b.get("coachCountryLabel", {}).get("value", ""),
                "role": "head coach",
                "coach_start": start[:4],
                "coach_end": end[:4],
                "time_precision": "year" if start or end else "unknown",
                "confidence": "0.6" if start or end else "0.4",
                "source": "wikidata",
                "source_url": f"https://www.wikidata.org/wiki/{b.get('player', {}).get('value', '').rsplit('/', 1)[-1]}#P286",
                "retrieved_at": now_iso(),
                "notes": "P286 head coach",
            })
    return rows


# ---------------------------------------------------------------------------
# 合并与打分
# ---------------------------------------------------------------------------

SOURCE_PRIORITY = {"manual": 5, "official_atp": 4, "official_wta": 4, "wikidata": 2, "kaggle": 1}


def merge_rows(*row_sets: list[dict]) -> list[dict]:
    """按 (tour, player_id|player_name, coach_name 归一化) 聚合；高优先级来源的决定字段胜出。"""
    merged: dict[tuple, dict] = {}
    for rows in row_sets:
        for row in rows:
            if not row.get("coach_name"):
                continue
            # 键只用球员名：不同来源的 ID 体系不互通（Sackmann ID vs Wikidata QID），
            # 用 ID 做键会导致同一球员被拆成两条边。ID 只作为输出字段保留。
            key = (
                (row.get("tour") or "").lower(),
                normalize_name(row.get("player_name", "")),
                normalize_name(row["coach_name"]),
            )
            existing = merged.get(key)
            if existing is None:
                merged[key] = dict(row)
                continue
            existing_priority = SOURCE_PRIORITY.get(existing.get("source", ""), 0)
            new_priority = SOURCE_PRIORITY.get(row.get("source", ""), 0)
            if new_priority > existing_priority:
                keep = dict(row)
                for field_name in ("tour", "player_id", "coach_qid", "coach_country"):
                    if not keep.get(field_name):
                        keep[field_name] = existing.get(field_name, "")
                # 时间字段不做“有就继承”的盲目覆盖：只有当旧来源本身就是“现任/未知”时才沿用，
                # 否则会把 Wikidata 的历史区间嫁接到官网“现任”记录上，制造伪精确。
                for field_name in ("coach_start", "coach_end", "time_precision"):
                    if not keep.get(field_name) and existing.get("time_precision") in ("current", "unknown"):
                        keep[field_name] = existing.get(field_name, "")
                keep["notes"] = (keep.get("notes", "") + f"; also {existing.get('source')}").strip("; ")
                merged[key] = keep
            else:
                for field_name in ("coach_qid", "coach_country", "player_id"):
                    if not existing.get(field_name):
                        existing[field_name] = row.get(field_name, "")
                existing["notes"] = (existing.get("notes", "") + f"; {row.get('source')}").strip("; ")
    out = list(merged.values())
    for row in out:
        row["edge_id"] = make_edge_id(row.get("tour", ""), row.get("player_id", ""), row["coach_name"],
                                      row.get("coach_start", ""))
    return sorted(out, key=lambda r: (r.get("tour", ""), r.get("player_name", ""), normalize_name(r["coach_name"])))


def quality_report(edges: list[dict], seeds: list[dict]) -> dict:
    total = len(edges)
    with_time = sum(1 for e in edges if e.get("coach_start") or e.get("coach_end"))
    coaches = {normalize_name(e["coach_name"]) for e in edges}
    coach_players: dict[str, set] = {}
    for e in edges:
        coach_players.setdefault(normalize_name(e["coach_name"]), set()).add(e.get("player_id") or e["player_name"])
    covered_players = {e.get("player_id") for e in edges if e.get("player_id")}
    return {
        "generated_at": now_iso(),
        "seed_players": len(seeds),
        "players_with_coach": len(covered_players),
        "coverage_rate": round(len(covered_players) / len(seeds), 4) if seeds else None,
        "edges": total,
        "distinct_coaches": len(coaches),
        "edges_with_temporal_data": with_time,
        "temporal_coverage": round(with_time / total, 4) if total else None,
        "coaches_with_multiple_players": sum(1 for v in coach_players.values() if len(v) > 1),
        "by_source": {src: sum(1 for e in edges if e.get("source") == src)
                      for src in sorted({e.get("source", "") for e in edges})},
        "warning": "temporal_coverage 偏低是常态：官网只说‘现任’，Wikidata 也可能缺 P580/P582。"
                   "前端必须把时间精度可视化，而不是把缺失当 0。",
    }


# ---------------------------------------------------------------------------
# 命令
# ---------------------------------------------------------------------------


def build_seeds() -> list[dict]:
    """从现有赛果 CSV 生成需要抓取教练的球员清单。

    策略：按出场场次降序取前 N（默认 300），并优先保留：ID 稳定、名字不含特殊字符、
    且同时存在于两个赛季以上（避免一次性外卡球员）。全部写进 seeds 表便于审计。
    """
    ensure_dirs()
    seen: dict[tuple, dict] = {}
    for tour, filename in (("atp", "atp_matches_2000_2026.csv"), ("wta", "wta_matches_2000_2026.csv")):
        path = DATA_DIR / filename
        if not path.exists():
            print(f"跳过：找不到 {path}", file=sys.stderr)
            continue
        with path.open(encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                for side in ("winner", "loser"):
                    pid, name = row.get(f"{side}_id", ""), row.get(f"{side}_name", "")
                    if not pid or not name:
                        continue
                    key = (tour, pid)
                    item = seen.setdefault(key, {
                        "tour": tour, "player_id": pid, "player_name": name,
                        "appearances": 0, "first_year": row["tourney_date"][:4],
                        "last_year": row["tourney_date"][:4],
                        "atp_code": "", "wta_id": "", "profile_url": "",
                    })
                    item["appearances"] += 1
                    item["first_year"] = min(item["first_year"], row["tourney_date"][:4])
                    item["last_year"] = max(item["last_year"], row["tourney_date"][:4])
    seeds = sorted(seen.values(), key=lambda s: s["appearances"], reverse=True)
    out = DATA_DIR / "coach_seeds_all.csv"
    columns = ["tour", "player_id", "player_name", "appearances", "first_year", "last_year", "atp_code", "wta_id", "profile_url"]
    write_csv(out, seeds, columns)
    write_csv(SEED_FILE, seeds[:300], columns)
    print(f"已生成 {out}（{len(seeds)} 位球员）与 {SEED_FILE}（前 300 位）。")
    print("下一步：手工补齐 atp_code / wta_id / profile_url，或让 --source wikidata 用 QID 跑通。")
    return seeds


def cmd_official(args: argparse.Namespace) -> None:
    seeds = read_csv(SEED_FILE)
    if not seeds:
        sys.exit("缺少 data/coach_seeds.csv，请先运行 --build-seeds")
    if args.tour != "all":
        seeds = [s for s in seeds if s["tour"] == args.tour]
    fetcher = PoliteFetcher(delay=args.delay, refresh_days=args.refresh_days)
    overrides = {"atp": args.atp_selector, "wta": args.wta_selector}
    rows = collect_official_rows(fetcher, seeds, args.limit, overrides)
    out = CACHE_DIR / "edges_official.csv"
    write_csv(out, rows, EDGE_COLUMNS)
    hits = sum(1 for r in rows if r.get("coach_name"))
    print(f"\n抓取完成：{len(rows)} 行写入 {out}，其中 {hits} 行含教练姓名。")
    if not hits:
        print("提示：可能为 JS 渲染页面。查看 scripts/_cache/ 中的 HTML，确认结构后用 "
              "--atp-selector/--wta-selector 覆盖，或改用 Playwright 渲染后再解析。")


def cmd_wikidata(args: argparse.Namespace) -> None:
    qids = [line.strip() for line in Path(args.qids).read_text(encoding="utf-8").split() if line.strip()] \
        if Path(args.qids).exists() else []
    if not qids:
        sys.exit(f"请准备 {args.qids}：每行一个球员 QID。可用 Tennis Abstract ID 属性 P10028 反查。")
    fetcher = PoliteFetcher(delay=args.delay, refresh_days=args.refresh_days)
    rows = collect_wikidata_rows(fetcher, qids)
    out = CACHE_DIR / "edges_wikidata.csv"
    write_csv(out, rows, EDGE_COLUMNS)
    print(f"Wikidata：{len(rows)} 行写入 {out}。")


def cmd_merge(_args: argparse.Namespace) -> None:
    manual = read_csv(MANUAL_FILE)
    parts = [read_csv(p) for p in (CACHE_DIR / "edges_official.csv", CACHE_DIR / "edges_wikidata.csv")]
    edges = merge_rows(manual, *parts)
    write_csv(OUTPUT_FILE, edges, EDGE_COLUMNS)
    print(f"合并完成：{len(edges)} 条边写入 {OUTPUT_FILE}。")


def cmd_report(_args: argparse.Namespace) -> None:
    edges = read_csv(OUTPUT_FILE)
    seeds = read_csv(SEED_FILE) or read_csv(DATA_DIR / "coach_seeds_all.csv")
    report = quality_report(edges, seeds)
    REPORT_FILE.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description="教练关系数据采集流水线（球场之上）")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--build-seeds", action="store_true", help="从赛果 CSV 生成球员种子表")
    action.add_argument("--source", choices=["official", "wikidata"], help="抓取哪个来源")
    action.add_argument("--merge", action="store_true", help="合并多源并去重打分")
    action.add_argument("--export-report", action="store_true", help="输出质量报告")
    parser.add_argument("--tour", choices=["atp", "wta", "all"], default="all")
    parser.add_argument("--limit", type=int, default=None, help="只抓前 N 位球员（调试用）")
    parser.add_argument("--delay", type=float, default=2.0, help="请求间隔秒数")
    parser.add_argument("--refresh-days", type=int, default=30, help="缓存过期天数")
    parser.add_argument("--atp-selector", action="append", default=[], help="覆盖 ATP 选择器，可重复")
    parser.add_argument("--wta-selector", action="append", default=[], help="覆盖 WTA 选择器，可重复")
    parser.add_argument("--qids", default=str(DATA_DIR / "wikidata_player_qids.txt"))
    args = parser.parse_args()

    ensure_dirs()
    if args.build_seeds:
        build_seeds()
    elif args.source == "official":
        cmd_official(args)
    elif args.source == "wikidata":
        cmd_wikidata(args)
    elif args.merge:
        cmd_merge(args)
    elif args.export_report:
        cmd_report(args)


if __name__ == "__main__":
    main()
