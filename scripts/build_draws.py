#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""为网站上地图里出现的每一站赛事生成单打签表 SVG（2000—2026，ATP / WTA）。

数据：data/matches_{atp,wta}.csv（由 data/raw/*.csv 精简而来，含 tid / 轮次 / 胜者 / 负者 / 比分）。
输出：draws/{tour}/{event_id}.svg（event_id 与目录一致，如 atp:2026-520），以及
      data/draws_manifest.json（event id → 说明），前端赛事详情里按目录 id 直接匹配。

做法与 scripts/build_roland_garros_brackets.py 的 2026 法网签表一致：
  · 轮次体系 R128→R64→R32→R16→QF→SF→F（或更小的 32/64 签），从决赛向下逐轮配对胜者与负者；
  · 树按「轮次广度优先」重新编号（第 1 场为左上一对，第 2 场为右侧相邻一对……），
    保证同一条线路的选手落在同一支；
  · 只看得到决赛血脉上的比赛（胜者一路向上打）才画；同一场比赛的胜者在多轮出现只生成一个节点。
数据缺失时如实处理：冠军在某一轮缺席就截断该分支并标「（未收录）」，不臆造对阵；
整站签表无法解析（总决赛循环赛、团体赛等）就不生成，前端也不显示签表按钮。
"""
from __future__ import annotations

import csv
import io
import json
import sys
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "draws"
MANIFEST = ROOT / "data" / "draws_manifest.json"

# 轮次序列（由大到小）：编码 → 中文列头
ROUND_LABEL = {
    "R256": "256强", "R128": "128强", "R64": "64强", "R32": "32强", "R16": "16强",
    "QF": "八强", "SF": "四强", "F": "决赛",
}
SEQS = [
    (256, ["R256", "R128", "R64", "R32", "R16", "QF", "SF", "F"]),
    (128, ["R128", "R64", "R32", "R16", "QF", "SF", "F"]),
    (64, ["R64", "R32", "R16", "QF", "SF", "F"]),
    (32, ["R32", "R16", "QF", "SF", "F"]),
    (16, ["R16", "QF", "SF", "F"]),
    (8, ["QF", "SF", "F"]),
    (4, ["SF", "F"]),
]

BG = "#102a42"
INK = "#f3f7fb"
MUTED = "#9eb6c9"
LINE = "#47718a"
GOLD = "#ffc66b"
BOX = "#1d4662"
BOX2 = "#20536b"
CHAMP_BOX = "#344d59"
FONT = "Microsoft YaHei,Arial,sans-serif"
BLANK = "（未收录）"

# 常见赛事的英文名 → 中文名（只用于标题；没有的用原名）
NAME_CN = {
    "Australian Open": "澳大利亚网球公开赛", "Roland Garros": "法国网球公开赛",
    "Wimbledon": "温布尔登网球锦标赛", "Us Open": "美国网球公开赛",
    "Indian Wells Masters": "印第安维尔斯大师赛", "Miami Masters": "迈阿密大师赛",
    "Monte Carlo Masters": "蒙特卡洛大师赛", "Rome Masters": "罗马大师赛",
    "Madrid Masters": "马德里大师赛", "Canada Masters": "加拿大大师赛",
    "Cincinnati Masters": "辛辛那提大师赛", "Shanghai Masters": "上海大师赛",
    "Paris Masters": "巴黎大师赛", "Indian Wells": "印第安维尔斯", "Miami": "迈阿密",
    "Madrid": "马德里", "Rome": "罗马", "Montreal": "蒙特利尔", "Cincinnati": "辛辛那提",
    "Wuhan": "武汉", "Beijing": "北京", "Guadalajara": "瓜达拉哈拉", "Dubai": "迪拜",
    "Doha": "多哈", "Charleston": "查尔斯顿", "Dublin": "都柏林",
    "Rotterdam": "鹿特丹", "Rio de Janeiro": "里约热内卢", "Acapulco": "阿卡普尔科",
    "Barcelona": "巴塞罗那", "Queen's Club": "女王俱乐部", "Halle": "哈雷",
    "Washington": "华盛顿", "Tokyo": "东京", "Basel": "巴塞尔", "Vienna": "维也纳",
    "St. Petersburg": "圣彼得堡", "Valencia": "瓦伦西亚", "Shenzhen": "深圳",
    "Antwerp": "安特卫普", "Astana": "阿斯塔纳", "Munich": "慕尼黑", "Dallas": "达拉斯",
    "Abu Dhabi": "阿布扎比", "Adelaide": "阿德莱德", "Brisbane": "布里斯班",
    "Sydney": "悉尼", "Eastbourne": "伊斯特本", "Berlin": "柏林", "Bad Homburg": "巴特洪堡",
    "Stuttgart": "斯图加特", "San Diego": "圣迭戈", "San Jose": "圣何塞",
    "Zhengzhou": "郑州", "Ningbo": "宁波", "Seoul": "首尔", "Ostrava": "奥斯特拉瓦",
    "Linz": "林茨", "Monterrey": "蒙特雷", "Merida": "梅里达", "Warsaw": "华沙",
    "Strasbourg": "斯特拉斯堡", "Hamburg": "汉堡", "Toronto": "多伦多",
    "Cleveland": "克利夫兰", "Chicago": "芝加哥", "Moscow": "莫斯科", "Birmingham": "伯明翰",
    "Brussels": "布鲁塞尔", "Carlsbad": "卡尔斯巴德", "Los Angeles": "洛杉矶",
    "New Haven": "纽黑文", "Stuttgart Masters": "斯图加特大师赛", "Stanford": "斯坦福",
    "Zhuhai": "珠海", "Cordoba": "科尔多瓦", "Buenos Aires": "布宜诺斯艾利斯",
    "Santiago": "圣地亚哥", "Umag": "乌马格", "Gstaad": "格施塔德", "Kitzbuhel": "基茨比厄尔",
    "Newport": "纽波特", "Bastad": "巴斯塔德", "Winston-Salem": "温斯顿-塞勒姆",
    "Chengdu": "成都", "Hangzhou": "杭州", "Almaty": "阿拉木图", "Marseille": "马赛",
    "Montpellier": "蒙彼利埃", "Delray Beach": "德尔雷比奇", "Los Cabos": "洛斯卡沃斯",
    "Atlanta": "亚特兰大", "Winnipeg": "温尼伯", "Auckland": "奥克兰", "Lyon": "里昂",
    "Geneva": "日内瓦", "Mallorca": "马略卡", "Parma": "帕尔马", "Belgrade": "贝尔格莱德",
    "Kitzbühel": "基茨比厄尔", "Bucharest": "布加勒斯特", "Istanbul": "伊斯坦布尔",
    "Rabat": "拉巴特", "Bogota": "波哥大", "Austin": "奥斯汀", "Cluj": "克卢日",
    "Cluj-Napoca": "克卢日-纳波卡", "Transylvania Open": "特兰西瓦尼亚公开赛",
    "Nottingham": "诺丁汉", "s-Hertogenbosch": "斯海尔托亨博斯", "'s-Hertogenbosch": "斯海尔托亨博斯",
    "Granby": "格兰比", "Hong Kong": "香港", "Osaka": "大阪", "Melbourne": "墨尔本",
    "Birmingham Classic": "伯明翰经典赛", "Prague": "布拉格", "Budapest": "布达佩斯",
    "Palermo": "巴勒莫", "Ljubljana": "卢布尔雅那", "Lausanne": "洛桑", "Kosice": "科希策",
    "Monastir": "莫纳斯提尔", "Tashkent": "塔什干", "Kuala Lumpur": "吉隆坡",
    "Quebec City": "魁北克城", "Tianjin": "天津", "Nanchang": "南昌", "Jiujiang": "九江",
    "Hua Hin": "华欣", "Houston": "休斯敦", "Delray Beach": "德尔雷比奇",
    "Brisbane International": "布里斯班国际赛", "Auckland Classic": "奥克兰经典赛",
}


def choose_system(rounds: set[str], first_round_count: int = 0):
    """根据实际出现的轮次挑一套能覆盖它的轮次序列。

    历史数据里常有「首轮只有 16 场（bye 多）、按 R64 标注」的赛事：轮次标签以 R64 开头，
    但真正的首轮席位只有 16 位 → 这站其实是 32 签（16 场「R32 首轮」）。这里从最小的签位开始试，
    只要该签位序列能覆盖出现的轮次、且第一轮的场数不超过该签位应有的容量，就选它（最小的那个）。
    """
    best = None
    for size, seq in SEQS:
        if not rounds <= set(seq):
            continue
        if not (set(rounds) & {seq[0], seq[-1]}):
            continue
        if first_round_count > size // 2:
            continue
        if best is None or size < best[0]:
            best = (size, seq)
    return best


def snapshot(rs: list[dict]):
    """把一站赛事的比赛记录转成「轮次 → 胜者 → 比赛」表。

    点名规则：出现的轮次必须能嵌入一套规范的轮次序列（R128→…→F 等 7 档），
    且最先出现的轮次场数不超过该签位首轮的容量（size/2）；在这些候选里取最小的签位
    （例：标 R64 但首轮只有 16 场的老赛事 → 32 签）。过滤掉 RR 循环赛等非单打轮次。
    数据不自洽（决赛不止一场、同轮同胜者重复）时返回 None，不生成签表。
    """
    # 循环赛（RR / ER）赛事没有淘汰签表：只要出现这些轮次就整站跳过
    if any(r["round"] in ("RR", "ER") for r in rs):
        return None
    rounds = set(r["round"] for r in rs if r["round"] in ROUND_LABEL)
    if not rounds:
        return None
    counts_all = {}
    for r in rs:
        if r["round"] in ROUND_LABEL:
            counts_all[r["round"]] = counts_all.get(r["round"], 0) + 1
    sysm = None
    for cand_size, cand_seq in SEQS:
        if not rounds <= set(cand_seq):
            continue
        first_present = next((x for x in cand_seq if x in rounds), None)
        if first_present is None:
            continue
        if counts_all.get(first_present, 0) > cand_size // 2:
            continue
        if sysm is None or cand_size < sysm[0]:
            sysm = (cand_size, cand_seq)
    if not sysm:
        return None
    size, seq = sysm
    counts = {rnd: 0 for rnd in seq}
    for r in rs:
        if r["round"] in counts:
            counts[r["round"]] += 1
    expect = size // 2
    for rnd in seq:
        if counts[rnd] > expect:
            return None
        expect = max(1, expect // 2)
    by = {}
    for r in rs:
        if r["round"] not in seq:
            continue
        key = (r["round"], r["wn"])
        if key in by:
            return None
        by[key] = r
    finals = [r for r in rs if r["round"] == "F"]
    if len(finals) != 1:
        return None
    return {"size": size, "seq": seq, "by": by, "champ": finals[0]["wn"], "final": finals[0], "n_matches": len(by)}


def build_tree(snap):
    """从冠军沿决赛血脉向下建树（每层节点数严格为 size/2, size/4, …, 1）。

    比赛节点：name = 比赛胜者；children = [胜者那一半, 负者那一半]。
    首轮节点（level == 1）：children = 两位首轮出赛选手（胜者, 负者）。
    缺某轮记录时，该空缺一直用「（未收录）」的完整子树枝补到首轮席位——保持签表骨架，
    但不反推对阵（所以不会凭空出现选手名）。缺记录的选手本身仍会放在缺失处那一格。
    """
    seq, by = snap["seq"], snap["by"]
    rounds = len(seq)

    def blank(level):
        """一个 level 层的空位子树（从 level 轮到首轮席位全是「未收录」）。"""
        if level == 0:
            return {"name": BLANK, "leaf": True, "round": seq[1], "missing": True}
        return {"name": BLANK, "round": seq[level], "missing": True,
                "children": [blank(level - 1), blank(level - 1)]}

    def subtree(round_, winner, level):
        """level：rounds-1 = 决赛，1 = 首轮。"""
        r = by.get((round_, winner))
        if level == 1:
            if r is not None:
                return {"name": r["wn"], "score": r.get("score", ""), "round": seq[1],
                        "children": [{"name": r["wn"], "leaf": True, "round": seq[1]},
                                     {"name": r["ln"], "leaf": True, "round": seq[1]}]}
            return {"name": winner, "round": seq[1], "missing": True,
                    "children": [blank(0), blank(0)]}
        if r is None:
            # 这一轮比赛记录缺失：选手本人占据这一格（缺失不补造），下面补满空位保持签表骨架完整
            return {"name": winner, "round": seq[level], "missing": True,
                    "children": [blank(level - 1), blank(level - 1)]}
        prev = seq[level - 1]
        a = subtree(prev, r["wn"], level - 1)
        b = subtree(prev, r["ln"], level - 1)
        return {"name": r["wn"], "score": r.get("score", ""), "round": seq[level], "children": [a, b]}

    root = subtree("F", snap["champ"], rounds - 1)
    root["score"] = snap["final"].get("score", "")
    root["round"] = "F"
    return root


def split_halves(tree, size):
    """决赛两半：冠军所在的那一半放左半边（与 2026 法网签表一致：冠军在上半区、奖杯在中间）。"""
    kids = tree["children"]

    def leaf_count(n):
        if not n.get("children"):
            return 1
        return sum(leaf_count(c) for c in n["children"])

    return (kids[0], kids[1]) if leaf_count(kids[0]) >= leaf_count(kids[1]) else (kids[1], kids[0])


def tree_integrity(snap, tree):
    """检查建树结果：节点总数、叶子数、每层节点数都必须是完整的二叉签位。"""
    size = snap["size"]

    def count(n):
        return 1 + sum(count(c) for c in n.get("children", []))

    layers = defaultdict(int)

    def rec(n, d):
        layers[d] += 1
        for c in n.get("children", []):
            rec(c, d + 1)

    rec(tree, 0)
    ok = count(tree) == size - 1 and layers[0] == 1
    for d, c in layers.items():
        if c != 2 ** d:
            ok = False
    return ok


# ---------------------------------------------------------------------------
# SVG 渲染
# ---------------------------------------------------------------------------
def esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def text_w(s, size):
    """粗略估宽（中文字符按 1em，其余按 0.56em）——只用于决定是否缩小字号。"""
    w = 0
    for ch in str(s):
        w += size * (1.0 if ord(ch) > 0x2E80 else 0.56)
    return w


def fit_label(label, box_w, base=16, min_size=10):
    size = base
    while size > min_size and text_w(label, size) > box_w - 14:
        size -= 0.5
    return size


def _side_nodes(half_root, rounds):
    """把半边子树按「轮次层」整理：layers[0] = 首轮出赛席位（叶子），layers[cols-1] = 半区冠军。

    cols = rounds - 1 层（首轮席位 → 半区冠军）。层号从叶子向上数：叶子 = 0，
    半区冠军 = 树的最大深度；节点「靠下」的层级由它到叶子的深度决定。
    每层节点数应为 size/2, size/4, …, 1。
    """
    cols = rounds - 1

    def deepest(n, d=0):
        if not n.get("children"):
            return d
        return max(deepest(c, d + 1) for c in n["children"])

    maxd = max(cols - 1, deepest(half_root))
    layers = defaultdict(list)

    def rec(n, depth):
        # 从叶子向上：layer = maxd - depth（叶子层 0）
        n["_layer"] = maxd - depth
        layers[n["_layer"]].append(n)
        for c in n.get("children", []):
            rec(c, depth + 1)

    rec(half_root, 0)
    # rows: 深度优先的叶子顺序（决定每层节点在垂直方向上的位置）
    rows = {}

    def leaves(n, counter):
        if not n.get("children"):
            rows[id(n)] = counter[0]
            counter[0] += 1
            return [rows[id(n)]]
        out = []
        for c in n["children"]:
            out += leaves(c, counter)
        return out

    leaves(half_root, [0])

    def node_rows(n):
        if not n.get("children"):
            return [rows[id(n)]]
        out = []
        for c in n["children"]:
            out += node_rows(c)
        return out

    for d, nodes in layers.items():
        for n in nodes:
            n["_rows"] = node_rows(n)
            n["_row"] = (min(n["_rows"]) + max(n["_rows"])) / 2
    return layers


def render_svg(snap, tree, title_cn, tour_label, year, banner=None):
    """返回 (svg_text, width_px, height_px)。版式与 2026 法网签表一致：左右两半向中心收拢，中央是决赛。"""
    size = snap["size"]
    seq = snap["seq"]
    rounds = len(seq)                      # 7 → 128 签
    cols = rounds - 1                      # 左/右半边各 cols 层（首轮席位 → 半区冠军）
    half_rows = size // 2
    if size >= 128:
        col_w, row_h = 132, 13
    elif size == 64:
        col_w, row_h = 132, 25
    elif size == 32:
        col_w, row_h = 150, 48
    else:
        col_w, row_h = 150, 60
    pad_x, pad_top, label_h = 22, 92, 28
    col_gap = 18
    half_w = cols * (col_w + col_gap) - col_gap
    center_w = 190
    W = pad_x * 2 + half_w * 2 + center_w
    body_h = half_rows * row_h
    H = pad_top + label_h + body_h + 56

    title = f"{year} {title_cn}  ·  签表"
    sub = f"{tour_label} 单打 · {size} 签 · 实际比赛结果 · {snap['n_matches']} 场有记录"
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" font-family="{FONT}">',
           f'<rect width="100%" height="100%" fill="{BG}"/>',
           f'<text x="{pad_x}" y="42" font-size="24" fill="{INK}">{esc(title)}</text>',
           f'<text x="{pad_x}" y="66" font-size="13" fill="{MUTED}">{esc(sub)}</text>']

    for i, rnd in enumerate(seq[:-1]):
        xL = pad_x + i * (col_w + col_gap)
        out.append(f'<text x="{xL}" y="{pad_top - 8}" font-size="11" fill="{MUTED}">{ROUND_LABEL.get(rnd, rnd)}</text>')
        xR = W - pad_x - col_w - i * (col_w + col_gap)
        out.append(f'<text x="{xR + col_w}" y="{pad_top - 8}" font-size="11" fill="{MUTED}" text-anchor="end">{ROUND_LABEL.get(rnd, rnd)}</text>')
    out.append(f'<text x="{W / 2}" y="{pad_top - 8}" font-size="11" fill="{MUTED}" text-anchor="middle">决赛</text>')

    def y_of(row):
        return pad_top + label_h + (row + 0.5) * row_h

    def x_of(side, d):
        return pad_x + d * (col_w + col_gap) if side == 0 else W - pad_x - col_w - d * (col_w + col_gap)

    left_root, right_root = split_halves(tree, size)
    halves = [_side_nodes(left_root, rounds), _side_nodes(right_root, rounds)]

    # 连线与盒子：从叶子列（0）到半区冠军列（cols-1）
    for side, layers in enumerate(halves):
        for d in range(0, cols):
            for n in layers.get(d, []):
                x = x_of(side, d)
                y = y_of(n["_row"])
                # 连线：从 d-1 列的两个子节点连到本节点
                if d > 0:
                    for c in n.get("children", []):
                        cy = y_of(c["_row"])
                        if side == 0:
                            cx = x_of(side, d - 1) + col_w
                            px = x
                        else:
                            cx = x_of(side, d - 1)
                            px = x + col_w
                        mid = (cx + px) / 2
                        out.append(f'<polyline points="{cx:.1f},{cy:.1f} {mid:.1f},{cy:.1f} {mid:.1f},{y:.1f} {px:.1f},{y:.1f}" fill="none" stroke="{LINE}" stroke-width="1.2"/>')
                is_leaf = (d == 0) or not n.get("children")
                bh = 15 if size >= 128 else (20 if size == 64 else 26)
                out.append(f'<rect x="{x:.1f}" y="{y - bh / 2:.1f}" width="{col_w}" height="{bh}" rx="4" fill="{BOX if is_leaf else BOX2}"/>')
                label = n.get("name", "")
                base = 10.5 if size >= 64 else 13
                size_px = fit_label(label, col_w, base=base, min_size=8)
                out.append(f'<text x="{x + 7:.1f}" y="{y + 3.6:.1f}" font-size="{size_px:.1f}" fill="{INK}">{esc(label)}</text>')

    # 半区冠军到决赛盒子
    cx = W / 2
    cy = pad_top + label_h + body_h / 2
    for side, layers in enumerate(halves):
        top = layers.get(cols - 1, [])
        for n in top:
            y = y_of(n["_row"])
            if side == 0:
                a = x_of(side, cols - 1) + col_w
                b = cx - center_w / 2
            else:
                a = x_of(side, cols - 1)
                b = cx + center_w / 2
            mid = (a + b) / 2
            out.append(f'<polyline points="{a:.1f},{y:.1f} {mid:.1f},{y:.1f} {mid:.1f},{cy:.1f} {b:.1f},{cy:.1f}" fill="none" stroke="{LINE}" stroke-width="1.4"/>')

    out.append(f'<rect x="{cx - center_w / 2:.1f}" y="{cy - 42:.1f}" width="{center_w}" height="84" rx="10" fill="{CHAMP_BOX}"/>')
    out.append(f'<text x="{cx - center_w / 2 + 12:.1f}" y="{cy - 24:.1f}" font-size="12" fill="{GOLD}">冠军</text>')
    champ = tree.get("name", "")
    out.append(f'<text x="{cx - center_w / 2 + 12:.1f}" y="{cy + 1:.1f}" font-size="{fit_label(champ, center_w - 20, 17, 10):.1f}" fill="{INK}">{esc(champ)}</text>')
    if tree.get("score"):
        out.append(f'<text x="{cx - center_w / 2 + 12:.1f}" y="{cy + 22:.1f}" font-size="13" fill="{GOLD}">{esc(tree["score"])}</text>')

    out.append(f'<text x="{pad_x}" y="{H - 22}" font-size="11" fill="{MUTED}">数据来源：Jeff Sackmann / Tennis Abstract 单打赛果 · 只画有记录的对阵，缺失不补造</text>')
    out.append("</svg>")
    return "".join(out), W, H


def main():
    only = set(sys.argv[1:])  # 可选：只生成指定的 event id（调试用）
    OUT.mkdir(exist_ok=True)
    manifest = {}
    total = 0
    skipped = 0
    for tour in ("atp", "wta"):
        cat = json.load(io.open(ROOT / "data" / f"catalogue_{tour}.json", encoding="utf-8-sig"))
        events = [e for e in cat["events"] if e.get("lat") is not None]
        by = defaultdict(list)
        for r in csv.DictReader(io.open(ROOT / "data" / f"matches_{tour}.csv", encoding="utf-8-sig")):
            by[r["tid"]].append(r)
        d = OUT / tour
        d.mkdir(exist_ok=True)
        for e in events:
            tid = e["id"].split(":", 1)[1]
            rs = by.get(tid, [])
            if only and e["id"] not in only:
                continue
            snap = snapshot(rs)
            if not snap:
                skipped += 1
                continue
            tree = build_tree(snap)
            name_cn = NAME_CN.get(e["name"], e["name"])
            title_cn = f"{e['year']} {name_cn}"
            banner = None
            svg, W, H = render_svg(snap, tree, name_cn, tour.upper(), e["year"], banner)
            fname = f"draws/{tour}/{e['id'].replace(':', '_')}.svg"
            (ROOT / fname).write_text(svg, encoding="utf-8")
            manifest[e["id"]] = {"file": fname, "size": snap["size"], "matches": snap["n_matches"], "w": W, "h": H,
                                 "title": title_cn}
            total += 1
            if total % 200 == 0:
                print(f"  {tour}: {total} …")
    (ROOT / "data" / "draws_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"generated {total} brackets, skipped {skipped}")


if __name__ == "__main__":
    main()
