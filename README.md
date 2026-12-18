# 球场之上 · 网球地理与关系网络

数字人文导论课程项目。用 Jeff Sackmann / Tennis Abstract 的 ATP 与 WTA 单打赛果（2000—2026），做两件事：

1. **世界地图**：按赛事级别着色——大满贯 ⬤黄、1000 赛 ⬤蓝、500 赛 ⬤绿；250 及以下默认不上图，可用开关以灰色标记显示。
2. **关系网络**：把交手记录变成球员网络，支持按赛季筛选、高频球员视图与单球员自我中心视图；赛季选择与数据页同步。

排版与图形约定：全站使用**仿宋**字体；关系网络节点等角分布在椭圆轨道上、**大小一致**（出场量在节点悬停提示与右侧球员档案中展示）、连线为直线；世界地图的城市标记按场次取较小的半径，避免遮挡底图。

首页轮播沿用原有的四张背景图。导航共五个入口：数据切片 / 世界地图 / 关系网络，以及个性化平台的 **我的档案** / **每日答题**；方法说明并入「数据切片」页底部。

> 积分商店、积分系统、我的卡片与成就徽章已移除（2026-12）。球员收藏卡样式改由世界地图的「巡回赛详情（城市面板）」展示（见下文）；`?page=store` 不再对应任何页面。

## 个性化平台（Personalized Tennis Platform）

在原有分析、地图、关系网络之上增加了个人收藏与每日答题。**全部个人数据保存在浏览器 LocalStorage**，不需要后端或注册。

| 功能 | 入口 | 说明 |
|---|---|---|
| 收藏 | 球员档案（网络页右侧栏）/ 最近赛果 / 城市面板球员卡角落星标 / 赛事系列 / 未定位赛事 | 点击收藏只保存对应对象的唯一 ID（球员 ID、比赛键 `tid\|date\|round\|w\|l`、赛事目录 ID、赛事系列 `tour:tag`），不重复存储赛果本体；网络图节点本身不再有收藏星标 |
| 我的档案 | `?page=mytennis` | 收藏球员 / 比赛 / 巡回赛的统计与列表；数据存于 LocalStorage。已不再有「我的卡片」「成就徽章」区块。「我的球员」以球员卡呈现：彩色球员卡（与地图赛事详情同一版式）＋右侧直接展开的基础信息（国籍、持拍手、出生年份、身高、冠军数、最佳年终排名、巡回赛、收藏日期）；点卡片进入该球员的交手网络，点「★ 已收藏」取消收藏。「我的比赛」「我的巡回赛」仍为列表；「我的巡回赛」**不显示收藏日期**，而是显示该届比赛大致举办的月份时段（按开赛日推算：1—10 日→「X月初」、11—20 日→「X月中」、21 日以后→「X月末」，如澳网「2026 · 1月中」、温网「2025 · 6月末」）；每张赛事系列卡片下方附「近两届签表」：按年份倒序取该系列最近两届赛事，并排显示两张签表缩略图（年份 / 月份时段 / 赛事 / 签位数 / 冠军），点击缩略图打开全站签表查看器（大图）；某届没有签表时显示「暂无签表」，数据未载入时给出说明 |
| 每日答题 | `?page=quiz` | 每天五题，按日期固定且刷新不变；候选题来自本地赛果、球员档案、赛事目录及少量人工编写的常识题；只记录答题进度与答对情况（不再计分） |

技术要点：

- `tennis-platform.js` 负责 LocalStorage 数据模型、题目生成与渲染；`app.js` 只暴露少量钩子（收藏判断、探索计数、详情跳转）。
- 存储键 `courtAndConnections.v1`，结构：`profile`（昵称）、`favs`（players / matches / events / tournaments）、`quiz`（按日期保存答题进度）、`progress`、`explore`（城市、交手对）、`meta`。旧数据里遗留的 `cards`、`achievements`、`achievementsAt`、`points`（积分与流水）在载入时会被丢弃，不再保留。
- 每日题目由 `data/collectibles.json` 固定题与本地赛事、赛果、球员档案生成的候选题组成；按日期确定抽题顺序，并跳过该用户历史答对的题。题目正确答案源自本地字段或固定题解释，不调用生成式 AI 产生赛果。
- Quiz 抽题使用日期哈希种子的伪随机数，因此不依赖网络或后端；如果目录数据尚未载入，页面会提示稍候并按数据就绪后自动刷新。

### 固定题库（`data/collectibles.json`）

`data/collectibles.json` 是**可直接编辑**的固定题库（`quiz` 数组），改完刷新页面即生效，不需要改代码；其中的 `cards` 数组已不再被前端读取（球员卡信息现在直接取自赛果数据、球员档案与 `排名/` 名单）。

- 固定题字段：`id`、`type`、`question`、`options`（数组）、`answer`（正确选项下标）、`explain`、可选 `date: "YYYY-MM-DD"` 表示只在当天出现。

### 巡回赛详情（城市面板）里的签表小图、球员卡与名片

在地图上点选城市后，每个赛事（巡回赛详情）的排布是：赛事头 → 冠军 → **签表小图** → **本站球员**（照片卡 + 无照片球员的成绩名片）。

- **签表小图**：每站有签表的赛事在球员卡上方显示一张签表缩略图（`draws/…svg`，高度封顶 240px），点小图即用全屏查看器打开同一张大图；小图区块有自己的「▾ 签表 · 128签」收起按钮，收起后只剩这一行，再点展开。
- **本站球员**：区块标题旁有「▾ 本站球员 · 共 N 位」收起按钮（以及「照片卡 N 位 · 名片 M 位」图例），收起后照片卡与名片都不渲染，再点恢复。
- **有照片的球员 → 照片卡**（版式与参考的「球员收藏卡」一致，照片保持彩色）：深色卡面 + 描边相框，相框内顶部为球员姓名、底部为**最佳年终排名**（`排名/all_years_top10.csv`，未进过年终前十显示“年终排名未收录”）与 ATP / WTA 角标；相框下方再列姓名与“本站 N 场”。描边在鼠尾草绿 / 梅紫两色间交替；照片来自 `images/players/`。每个赛事默认先显示 5 张照片卡，点「展开更多照片卡 · 共 N 位 ↓」可展开到最多 24 张，关闭面板后恢复默认。
- **没有照片的球员 → 名片**：浅色卡片，显示姓名（首字母头像）、本站**最好成绩**徽章（冠军 / 亚军 / 四强 / 八强 / 16强 / 32强 / 64强 / 128强 / 首轮 / 小组赛 / 参赛，由各轮赛果推算：决赛胜者=冠军、负者=亚军、半决赛告负=四强、八强赛告负=八强……）、国籍与“本站 N 场”；冠军为金底、亚军为银灰底、四强/八强为深色底。名片区按成绩、出场次数排序，全部名片一次列出，不参与“展开更多”。
- **点击任意一张卡（照片卡或名片）→ 进入该球员的「全赛季交手网络」**：关闭城市面板，跳到「关系网络」页并把赛季设为「全部赛季」、聚焦该球员；标题显示为「某某 · 全赛季交手网络 · 返回全局」，图下方说明该球员全赛季共交手过多少位对手（对手边不受连线阈值限制，最多显示交手次数最多的 30 位），右侧同时展开该球员档案。照片卡用整卡按钮进入，名片用姓名区按钮进入。
- 卡片角落的小星标是「收藏球员」按钮（与球员档案里的收藏按钮、My Tennis 的球员收藏是同一份数据）：只收藏不跳转，点亮后变金色；照片卡保持照片彩色，名片保持浅色。

### 球员照片（`images/players/`）

`排名/unique_players.csv` 列出的 158 名球员，加 Greg Rusedski 与 Björn Borg 两名补充球员，共 160 张照片，存于 `images/players/<slug>.jpg`。来源记录在 `images/players/manifest.json`（Getty 资产 ID、alt 描述、搜索页 URL、下载时间）。

- 重新抓取/增量抓取：`python scripts/fetch_getty_photos.py`（`--force` 全部重抓，`--limit N` 试跑；默认读 `排名/unique_players.csv`，`--xlsx` 改为读 `atp排名.xlsx` 的 Sheet1/Sheet2，`--csv` 可指定其它名单；脚本在可访问的 Getty 地区域名上搜索，避开主站 Cloudflare 限制）。
- 选图规则：优先球场上的单人比赛照（alt 含 match / round / serve / returns 等关键词），对红毯、颁奖礼、发布会、杂志拍摄、出席活动、看台旁观、合影类描述大幅降分；alt 以别的球员开头（描述主角不是该球员）也会降分。文件名与 manifest 的 `alt` 可用来人工核对。
- 使用方式：球员卡与关系网络的球员档案自动显示对应照片（按姓名匹配 manifest）。
- **版权**：Getty Images 图片受版权保护，现有下载仅用于课程项目示意图，请勿公开传播或商用；若要公开发布，请替换为自由授权图片（如 Wikimedia Commons 的 CC 授权照片）或从 Getty 获取正式授权。

### 单打签表图（`draws/`）

- `scripts/build_draws.py` 用 `data/matches_{atp,wta}.csv` 为**地图上有落点的每一站赛事**生成单打签表 SVG：`draws/atp/<event_id>.svg`、`draws/wta/<event_id>.svg`（如 `atp:2025-580` → `draws/atp/atp_2025-580.svg`），并写出清单 `data/draws_manifest.json`（event id → 文件 / 签位数 / 场数 / 宽高 / 标题）。当前约 2990 张（2000—2026，ATP + WTA；总决赛循环赛、团体赛与数据无法解析的 37 站不生成）。
- 版式与 2026 法网签表相同：左右两半向中间收拢，中央是冠军盒；128 / 64 / 32 签按轮次自适应列宽与行高；首轮列是「首轮出赛席位」，每轮只显示该场胜者名并附比分；**缺失的对阵不补造**，用「（未收录）」占位保持签表骨架完整，冠军沿决赛血脉一路向上（数据缺失时该选手放在当前位置）。签位列按「胜者树」排序，靠近同一半区的选手在同一支。
- 赛事详情（城市面板）里每个有签表的赛事在球员卡上方显示签表小图（点小图或「⤢ 放大查看」打开全屏查看器）；查看器可缩放（− / + / 适应窗口 100%）、滚动、Esc 或 × 关闭、「新窗口打开原图」；清单里没有签表的赛事（如年终总决赛 RR、团体赛）不显示小图与按钮。
- 「我的档案 → 我的巡回赛」的赛事系列卡片下方同样显示该系列**近两届**的签表缩略图（`?page=mytennis`），点击打开同一个签表查看器；数据由 `app.js` 的 `Platform.getTours()`（新增 `draws` 字段）与 `Platform.openDraw(eventId)` 提供给平台模块。
- 重新生成：`python scripts/build_draws.py`（全量，约 1 分钟）；也可带 event id 只生成某几站，例如 `python scripts/build_draws.py atp:2025-580`。重建赛事数据（`build_data.py`）后请重跑一次。

## 运行

```powershell
# 本目录下
python -m http.server 8010
```

浏览器打开 <http://localhost:8010>。必须走本地 HTTP 服务，直接双击 `index.html` 会因浏览器安全策略无法读取 CSV。

## 目录

```
index.html            页面骨架（三个主页面 + 首页 + 方法说明 + My Tennis / Quiz / Store）
styles.css            样式与级别配色（含平台组件）
app.js                数据解析、地图、网络、筛选逻辑（含平台钩子）
tennis-platform.js    个性化平台：收藏 / 每日 Quiz / LocalStorage 数据模型
images/players/        排名/unique_players.csv 158 名球员的 Getty 缩略图 + manifest.json
首页背景图/            首页轮播图片
draws/                 每站赛事的单打签表 SVG（atp/ 与 wta/ 两个子目录，文件名 = 目录事件 id）
签表图/                2026 法网手工版签表 PNG/SVG（参考样式；站点使用的是 draws/ 下的同名文件）
data/
  collectibles.json   卡片目录 + 每日 Quiz 固定题（可直接编辑）
  matches_atp.csv     精简赛后表（前端解析）
  matches_wta.csv
  catalogue_atp.json  赛事目录 + 城市聚合（地图与城市面板的数据源）
  catalogue_wta.json
  event_locations_supplemental.json  补充的 ATP / WTA 城市赛事地点
  data_manifest.json  构建报告：覆盖区间、月份缺口、各级别场次
  event_catalogue.csv 人工核对的城市/级别/起止年份目录（构建输入）
  event_websites.json 赛事官方网站（人工核对子集，按目录 tag 索引；仅大满贯 / 1000 / 500 显示，250 及以下不显示）
  world_110m_admin_0_countries.geojson  世界底图（Natural Earth，公共领域）
  players_atp.json    球员表派生的档案（持拍手、身高、出生年、冠军数）
  players_wta.json
  raw/                从 zip 解压出的 54 个年度赛果 + 2 张球员表（约 34 MB，可在归档更新后重跑重建）
scripts/
  build_events.py     生成 event_catalogue.csv
  build_data.py       合并原始 CSV → 生成 data/ 下的前端文件
  build_draws.py      为地图上的每站赛事生成单打签表 SVG（draws/ + data/draws_manifest.json）
  build_roland_garros_brackets.py  早期手工版 2026 法网签表 PNG/SVG（签表图/，已并入 build_draws.py）
  selfcheck.js        Node 环境下的渲染自检（无需浏览器）
  coach_pipeline.py   教练数据流水线（见 COACH_NOTES.md，尚未接入站点）
```

## 数据来源与重建

原始数据：`tennis-sackmann-archive-main.zip`（[Aneeshers/tennis-sackmann-archive](https://github.com/Aneeshers/tennis-sackmann-archive)，
Jeff Sackmann / Tennis Abstract 整理，CC BY-NC-SA 4.0）。`scripts/build_data.py` 会：

1. 从 zip 解压 `atp/atp_matches_YYYY.csv`、`wta/wta_matches_YYYY.csv`（2000—2026）与两张球员表到 `data/raw/`；
2. 27 个年度文件逐行合并、按 `tourney_id + match_num + score` 去重、排除 `W/O`；
3. 用 `event_catalogue.csv`（人工核对的城市 / 级别 / 起止年份目录）与 `event_locations_supplemental.json` 判定级别并补充城市坐标；
4. 生成 `data/matches_*.csv`、`data/catalogue_*.json`、`data/players_*.json` 和 `data/data_manifest.json`。

```powershell
python scripts/build_data.py          # 有 zip 就自动解压，否则读 data/raw/
python scripts/build_events.py        # 只有改了赛事目录时才需要
```

玩家表带来两项原本没有的字段：**统一的全名与国籍**（赛果文件里的名字有拼写变体），
以及球员档案页的**持拍手、身高、出生年、档案内冠军数**。

### 关于 2026 年数据

**即使使用最新归档，2026 年数据仍止于 2026-05-25**（ATP 1449 场、WTA 1295 场，6—12 月无记录）。
这是上游 Sackmann 数据本身的截止点，不是本项目的抓取问题。

可用但未采用的补充来源（需要注册并提供个人 token，因此没有写进站点）：
[Kaggle: WTA/ATP 赛果](https://www.kaggle.com/datasets) 等第三方汇总。
页面会在「数据切片」页明确提示该赛季月份缺口，避免把不完整赛季当成完整赛季比较。

## 自检

```powershell
node scripts/selfcheck.js
```

在 Node 里用最小 DOM 桩真实执行 `app.js` 与 `tennis-platform.js` 的渲染路径，覆盖数据解析、统计、时间线、地图落点、网络图、椭圆节点布局、城市面板、球员档案、WTA 切换，以及个性化平台的收藏、取消收藏、收藏按钮渲染、探索计数、每日 Quiz 固定题目与计分、每日上限、每日限制、导出导入与页面渲染（已移除的成就与商店不再覆盖）。

可选的浏览器端到端自检（需要本机有 Edge / Chrome 并以远程调试端口启动）：

```powershell
# 终端 A：启动无头浏览器（端口 9226）
msedge --headless=new --disable-gpu --no-first-run --remote-debugging-port=9226 --user-data-dir=%TEMP%\pt-edge about:blank
# 终端 B：确认站点在 http://localhost:8010 运行后
$env:CDP_PORT='9226'; node scripts/browsercheck.js
node scripts/cdp-shot.js "http://localhost:8010/index.html?page=mytennis" 390 844 shots\mytennis-mobile.png
```

`scripts/browsercheck.js` 通过 Chrome DevTools Protocol 驱动真实浏览器点击收藏、答题、兑换并刷新验证 LocalStorage 持久化；`scripts/cdp-eval.js` / `cdp-shot.js` 是调试辅助工具（执行表达式、移动端溢出检查与截图）。

## 级别判定规则

| 数据级别 | 判定 |
|---|---|
| `G` | 大满贯（slam，黄） |
| `M` / `PM` | 1000 赛（蓝） |
| `A` / `P` | 500 或 250 赛（绿 / 灰），由 `event_catalogue.csv` 的级别修正，未命中的按 250 计入 |
| `F` | 年终总决赛（紫，默认不上图） |
| `D`、Davis/BJK Cup、United Cup、Olympic | 团体赛（棕，默认不上图） |
| WTA `T1—T5`（2000—2008） | 旧分级，标为 legacy 且默认不上图，不强行折算为今天的级别 |
| 挑战赛 / 低级别 | 仅计入统计，不上图 |

同名赛事在两个巡回赛里级别不同（Beijing、Dubai、Doha、Tokyo 等）时，按 `m*` / `w*` 前缀区分，**不会跨巡回赛继承级别**。

## 已知限制

- **2026 年数据不完整**：本地文件止于 2026-05-25，法网之后至年底的赛果缺失，页面已明确提示，不能据此判断该赛季规模。
- **城市坐标是城市中心，不是球场位置**：补充目录使用 Natural Earth 1:10m Populated Places 公共领域地名数据，并纳入更多 250 赛事及历史举办城市；少数缺少地名点位的举办地使用城市中心近似坐标，不适合精确导航。
- 同一城市的不同赛事会合并为一个地图地点，选中后列出有坐标的赛事级别、场地、年份和决赛信息。ATP 加拿大大师赛按举办赛季标注多伦多/蒙特利尔轮换地点；其他无法唯一确认地点的赛事（如 Laver Cup、团体赛）继续列在「未定位的赛事」中，不猜测固定地点。
- **旧数据里的 ATP Adelaide / Brisbane 等在 2026 年转为 250 赛**，目录按年份给出级别，但个别赛事改制年份可能与官方口径有一年出入。
- 退赛（`RET`）按源数据记录的胜者计入，仅排除 `W/O`；这一点在「数据切片」页的统计卡说明中标注。
- 本机 Python 3.12.10 的 `re` 对 `字母+?` 紧贴字面量的写法存在异常（`re.search("Coaches?", "Coach")` 返回 `None`），
  所以 `scripts/` 下的正则统一使用 `(?:x)?` 形式。这是构建脚本的问题，不影响网站运行。
