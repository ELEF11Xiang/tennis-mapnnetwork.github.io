# 教练关系数据：来源盘点、代码方案与前端接入

> 课程项目「球场之上」的扩展备忘录。配套脚本：`scripts/coach_pipeline.py`。
> 本文所有外部结论均在 2026-12-06 通过网络检索核对；本机当时**无外网访问**，故抓取流程未做真实跑通，
> 只做了离线单元冒烟测试（姓名清洗 / JSON-LD、CSS、正则三种解析 / 多源合并 / 质量报告）。

---

## 一、先说结论

1. **没有一个现成、好用、覆盖 2000—2026 的“球员—教练”开源数据库。**
   最接近的是 `bwandowando` 在 Kaggle 上的 [WTA Coaches](https://www.kaggle.com/datasets/bwandowando/womens-tennis-association-wta-coaches)，
   但它是**横切面**（现任教练清单），不含任职起止年份，也不覆盖历史。
2. **Wikidata 是最值得先做的免费来源**：`P286 head coach` 属性 + 可选的 `P580/P582` 起止限定符，
   且通过 `P10028 Tennis Abstract player ID` 能和现有 `player_id` 直接对齐，摆脱姓名匹配。
   但需注意：据 [WikiData 相关性分析](https://dicare.toolforge.org/properties/?property=10028)，
   8255 个网球条目里只有约 127 个同时带 `P286`，**覆盖率很低，只能当补充源**。
3. **官网是唯一能做“现任 + 历史”的主源，但必须自建**：ATP / WTA 球员页结构会变、多为 JS 渲染，
   建议 `requests + BeautifulSoup` 起步，抓不到再上 Playwright 渲染；务必限速 + 遵守 robots.txt。
4. **数据许可要分清**：Sackmann 数据是 CC BY-NC-SA 4.0；Kaggle 数据集有各自的 License；
   Wikidata 是 CC0。抓官网页面文本属于“事实性数据再整理”，教材项目引用需注明抓取日期与 URL。
5. 现有 `教练数据.py` 里有 3 个会直接造成脏数据的缺陷（见第三节）。

---

## 二、网上现成来源盘点

| 来源 | 内容 | 时间信息 | 覆盖 | 许可 | 怎么用 |
|---|---|---|---|---|---|
| **Wikidata P286**（[SPARQL](https://query.wikidata.org/)） | 球员条目上的 `head coach` | 可选 `P580/P582` 限定符 | 约 127 条同时具备（低） | CC0 | 最干净的对齐方式，见 `--source wikidata` |
| **Kaggle: WTA Coaches**（bwandowando） | 现任 WTA 教练 + `coached_players.csv` | 无（只有抓取时点） | WTA 顶层球员 | 看数据集页 | 快速拿到“现任”横切面，做演示够用 |
| **ATP 官网球员页** | 现任教练、部分历史教练 | 少量 | ATP | 站点条款 | 主源，需自写爬虫 |
| **WTA 官网球员页** | `Current Coach` 区块 | 无 | WTA | 站点条款 | 主源，需自写爬虫 |
| **Wikipedia / DBpedia** | 球员词条 Infobox 的 `coach` 字段 | 常无 | 名将为主 | CC BY-SA / CC0 | 用 `action=parse` 拿 Infobox，比直接爬正文稳 |
| Sackmann 仓库（[Aneeshers 镜像](https://github.com/Aneeshers/tennis-sackmann-archive)） | 赛果 / 排名 / 球员表 | 无教练字段 | 全 | CC BY-NC-SA 4.0 | **不含教练**，只用作球员名单与 `player_id` 对齐 |

补充事实：
- Sackmann 的 `atp_players.csv` 主字段是 `player_id, first_name, last_name, hand, birth_date, country_code, height`
  （见 [jonkuo/tennis_atp 的 README 摘录](https://github.com/jonkuo/tennis_atp)），**没有教练列**；
  不同镜像偶尔会多带一个 `wikidata_id`（见 [HuggingFace atp-players](https://huggingface.co/datasets/joshsgoldstein/atp-players)），
  若你的镜像有这一列，可直接用它去查 Wikidata 的 `P286`。
- 有研究团队做过含教练性别变量的女子团体赛数据，但明确说明教练数据来自教练官网 / 协会 / OnCourt，
  且因性别缺失剔除了约 40% 的世界组第三级别数据（[文献](https://www.tandfonline.com/doi/pdf/10.1080/23750472.2023.2235363)）——
  这正说明“教练”字段的可获得性本身就是个研究限制，值得写进方法页。

---

## 三、现有 `教练数据.py` 的问题（可改进点）

| 问题 | 后果 | 修法（已在新脚本实现） |
|---|---|---|
| `r"Coaches?\s*[:\-]?\s*([A-Z][A-Za-zÀ-ÿ.'’\- ]{2,60})"` 会把 “Coach / View More / Current Coach” 等文案当成姓名 | 脏边、假教练 | `clean_coach_names()`：去停用词 + 姓名格式校验 + 按 `&,/,and` 拆分 |
| WTA 用 `(.+?)` 跨区块抓文本 | 一个区块吞掉整段页面 | 只取 JSON-LD / 指定 CSS 选择器 / 冒号后的第一段 |
| `player_name` 直接来自手写清单，和赛果 CSV 的 `player_id` 没有关联 | 无法并入现有网络，只能另起炉灶 | 先用 `--build-seeds` 从赛果生成含 `player_id` 的种子表 |
| 只记录 `relationship_status="Current"`，写死在每行 | 所有边都没有时间，教练网络变成静态图 | 增加 `coach_start/coach_end/time_precision`，缺失必须显式标注 |
| 只 `time.sleep(2)`，不读 robots.txt、无缓存、失败即重跑 | 容易被封 / 重复请求 | `PoliteFetcher`：robots + 抖动限速 + 本地缓存 + 断点续跑 |
| 输出写死在 `C:\Users\xiang\Desktop\player_coaches.csv` | 换机器就崩 | 统一写到项目 `data/` |
| 无来源、无抓取时间 | 无法复核 | 每行带 `source/source_url/retrieved_at/confidence` |

另注：本项目使用的 Python 3.12.10 安装里，标准库 `re` 对 `s?` 紧贴字面量的某些组合会**误判不匹配**
（`re.search("Coaches?", "Coach")` 返回 `None`，而 `"Coach(?:es)?"` 正常）。新脚本已避开这类写法；
你在本机写别的正则时，建议统一用 `(?:x)?` 而非 `x?` 紧贴字母的形式。

---

## 四、数据模型（接前端用）

`data/coach_edges.csv` 一行 = 一条球员↔教练关系：

| 字段 | 说明 |
|---|---|
| `edge_id` | 稳定哈希主键 |
| `tour`, `player_id`, `player_name` | 与现有赛果 CSV 的球员 ID 对齐 |
| `coach_name`, `coach_qid` | 教练名 + Wikidata QID（若有，便于二次查询与去重） |
| `coach_country` | 教练国籍（Wikidata 提供） |
| `role` | head coach / assistant / hitting partner … |
| `coach_start`, `coach_end` | 允许缺失；**不要用 0 填** |
| `time_precision` | `year` / `current`（只知“现任”）/ `unknown` |
| `confidence` | 0—1，给前端画线透明度或虚线用 |
| `source`, `source_url`, `retrieved_at`, `notes` | 可复核 |

---

## 五、运行步骤

```powershell
# 0) 补齐本机缺失依赖（当前 beautifulsoup4 因缺 typing_extensions 导不进来）
python -m pip install -U typing_extensions
python -m pip install -r scripts\requirements.txt

# 1) 从赛果 CSV 生成待抓取的球员种子表（已跑通，产出 5641 / 前 300 位）
python scripts\coach_pipeline.py --build-seeds

# 2) 先用 Wikidata 跑通全链路（不需要请求官网）
#    准备 data\wikidata_player_qids.txt：每行一个球员 QID
python scripts\coach_pipeline.py --source wikidata

# 3) 官网小样本试跑，只看日志里 hit= 是 jsonld / css / regex 哪一种
python scripts\coach_pipeline.py --source official --tour wta --limit 5

# 4) 全量（默认 2 秒间隔 + 抖动）
python scripts\coach_pipeline.py --source official --tour atp --limit 300
python scripts\coach_pipeline.py --source official --tour wta --limit 300

# 5) 合并多源 + 人工台账（data\coach_manual.csv 优先级最高）
python scripts\coach_pipeline.py --merge

# 6) 覆盖率与时间精度报告
python scripts\coach_pipeline.py --export-report
```

**如果第 3 步 `hit` 全是 `none`**：说明页面是 JS 渲染，把获取层换成 Playwright：

```python
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    page = p.chromium.launch().new_page()
    page.goto(url, wait_until="networkidle")
    html = page.content()          # 再交给 extract_coaches(html, selectors)
```

**人工台账 `data/coach_manual.csv`** 建议字段同 `EDGE_COLUMNS`，至少填
`tour, player_id, player_name, coach_name, coach_start, coach_end, time_precision, source=manual, source_url`。
这是唯一能保证“历史区间”准确的来源——教材项目里，30—50 条手工核对过的边
比 500 条爬来的脏边价值更高。

---

## 六、前端“教练网络”页建议

- 新增第 6 个页面 `?page=coaches`，与现有 `data-page-link` 机制一致，只需在 `index.html` 的 `pages` 对象加 `coaches`。
- 图模型：**二部图**。左列球员（复用 `player_id`），右列教练，边颜色编码 `time_precision`：
  实线=有年份，虚线=仅“现任”，灰色=时间未知。教练节点大小 = 带过的球员数。
- 复用现有 `networkGraph` 的 SVG 渲染与交互，但**不要**和对手网络共用筛选状态（README 已说明切换巡回赛会重置状态）。
- 交叉分析（课程论文的亮点）：
  1. 教练网络的**连通分量**：同一教练带过多个球员 → 球员之间通过教练间接相连，和“对手边”叠加能问
     “与未来对手曾师出同门”的概率；
  2. 教练**国籍**与球员成绩的关系（用现有 `winner_rank/loser_rank` 与结果）；
  3. 教练换任**时间对齐**：换教练前后 6 个月的胜率变化（需要 `coach_start`，用 `time_precision` 过滤）。
- 方法页必须新增一段：教练数据是**非结构化文本抽取**，覆盖率低、时间粒度粗，
  因此教练网络**不能解释为因果**——这和现有“关系网络=比赛记录”的立场一致。

---

## 七、已知限制

- 本机无外网，脚本未跑真实抓取；选择器是“起点”，首次运行必须看日志校准。
- 官网抓取可能受条款限制，请控制频率（≥2 秒）、只抓公开个人信息、不要绕过登录或反爬。
- 姓名匹配仍是主要误差源：`Djokovic` / `Đoković`、`Ivan Ljubičić` 等需要 `normalize_name` + 可选的 fuzzy 复核。
  能拿到 `P10028` 或官网球员 code 时，优先用 ID 对齐而不是姓名。
- `coach_edges.csv` 中 `tour` 为空的 Wikidata 记录，需要你补一张 `player_name → tour/player_id` 映射后再合并。
