# 球场之上 · 网球地理与关系网络

数字人文导论课程项目。用 Jeff Sackmann / Tennis Abstract 的 ATP 与 WTA 单打赛果（2000—2026），做两件事：

1. **世界地图**：按赛事级别着色——大满贯 ⬤黄、1000 赛 ⬤蓝、500 赛 ⬤绿；250 及以下默认不上图，可用开关以灰色标记显示。
2. **关系网络**：把交手记录变成球员网络，支持按赛季筛选、高频球员视图与单球员自我中心视图；赛季选择与数据页同步。

排版与图形约定：全站使用**仿宋**字体；关系网络节点等角分布在椭圆轨道上，大小对应出场量、连线为直线；世界地图的城市标记按场次取较小的半径，避免遮挡底图。

首页轮播沿用原有的四张背景图。导航共六个入口：数据切片 / 世界地图 / 关系网络，以及个性化平台的 **我的档案** / **每日答题** / **积分商店**；方法说明并入「数据切片」页底部。

## 个性化平台（Personalized Tennis Platform）

在原有分析、地图、关系网络之上增加了个人收藏、每日挑战、积分商店与成就系统。**全部个人数据保存在浏览器 LocalStorage**，不需要后端或注册。

| 功能 | 入口 | 说明 |
|---|---|---|
| 收藏 | 关系网络节点 ☆ / 球员档案 / 最近赛果 / 城市面板赛事卡 / 赛事系列 / 未定位赛事 | 点击收藏只保存对应对象的唯一 ID（球员 ID、比赛键 `tid\|date\|round\|w\|l`、赛事目录 ID、赛事系列 `tour:tag`），不重复存储赛果本体 |
| 我的档案 | `?page=mytennis` | 本机积分余额、收藏与卡片统计、最近收藏、球员 / 比赛 / 巡回赛收藏分类、我的卡片、成就徽章与积分流水；数据存于 LocalStorage |
| 每日答题 | `?page=quiz` | 每天五题，按日期固定且刷新不变；候选题来自本地赛果、球员档案、赛事目录及少量人工编写的常识题；答对过的题不会再次出现，错题可重做；答对 +20、看提示后答对 +15、五题全对奖励 +20、每日上限 120、答错不扣分 |
| 积分商店 | `?page=store` | 158 位年终前十名单球员与 2 位补充球员，以及四大满贯赛事卡；全部 20 积分，可按卡片状态与球员卡 / 赛事卡筛选；兑换后自动进入我的卡片 |
| 成就 | 自动解锁 | First Serve（完成一次 Quiz）、Perfect Game（一天答对五题）、Tennis Scholar（累计答对 50 题）、Collector（收藏 10 位球员）、Explorer（探索 10 个赛事城市）、Rivalry Hunter（查看 10 组交手关系） |

技术要点：

- `tennis-platform.js` 负责 LocalStorage 数据模型、题目生成、计分、兑换与渲染；`app.js` 只暴露少量钩子（收藏判断、探索计数、详情跳转）。
- 存储键 `courtAndConnections.v1`，结构：`profile`（昵称）、`favs`（players / matches / events / tournaments）、`quiz`（按日期保存答题进度）、`progress`、`points`（balance + ledger）、`cards`、`achievements`、`explore`（城市、交手对）、`meta`。
- 每日题目由 `data/collectibles.json` 固定题与本地赛事、赛果、球员档案生成的候选题组成；按日期确定抽题顺序，并跳过该用户历史答对的题。题目正确答案源自本地字段或固定题解释，不调用生成式 AI 产生赛果。
- Quiz 抽题使用日期哈希种子的伪随机数，因此不依赖网络或后端；如果目录数据尚未载入，页面会提示稍候并按数据就绪后自动刷新。

### 自行填充卡片与题目

`data/collectibles.json` 是**可直接编辑**的卡片目录与固定题库（`cards` / `quiz` 两个数组），改完刷新页面即生效，不需要改代码：

- 球员卡字段：`id`（唯一，建议 `pc-` 前缀）、`kind: "player"`、`name`、`nationality`（或 `ioc`）、`tour`、`born`、`hand`（`R`/`L`）、`titles`、`finals`、`achievement`（代表性成就）、`rarity`（`common` / `rare` / `epic` / `legendary`）、`number`（卡片编号）、`image`（图片路径，留空则用姓名首字母头像）、`color`（卡面主色）。
- 赛事卡字段：`id`、`kind: "tournament"`、`tournament`（赛事名）、`name`（中文名）、`city`、`country`、`surface`（`Hard`/`Clay`/`Grass`/`Carpet`）、`founded`、`venue`、`weeks`、`info`、`rarity`、`number`、`image`、`color`。
- 固定题字段：`id`、`type`、`question`、`options`（数组）、`answer`（正确选项下标）、`explain`、可选 `date: "YYYY-MM-DD"` 表示只在当天出现。
- **图片与赛事标识请使用已获授权的素材**：球员照片、赛事 logo 可能受版权保护；目录默认只内置首字母头像与配色，未包含任何受版权保护的图片。卡面文字为原创说明（球员成就数据来自 Sackmann 档案）。
- `price` 字段可选；缺省时按 `rarity` 的固定价，赛事卡按 Epic 500 计。

### 球员照片（`images/players/`）

`排名/unique_players.csv` 列出的 158 名球员，加 Greg Rusedski 与 Björn Borg 两名补充球员，共 160 张照片，存于 `images/players/<slug>.jpg`。来源记录在 `images/players/manifest.json`（Getty 资产 ID、alt 描述、搜索页 URL、下载时间）。

- 重新抓取/增量抓取：`python scripts/fetch_getty_photos.py`（`--force` 全部重抓，`--limit N` 试跑；默认读 `排名/unique_players.csv`，`--xlsx` 改为读 `atp排名.xlsx` 的 Sheet1/Sheet2，`--csv` 可指定其它名单；脚本在可访问的 Getty 地区域名上搜索，避开主站 Cloudflare 限制）。
- 选图规则：优先球场上的单人比赛照（alt 含 match / round / serve / returns 等关键词），对红毯、颁奖礼、发布会、杂志拍摄、出席活动、看台旁观、合影类描述大幅降分；alt 以别的球员开头（描述主角不是该球员）也会降分。文件名与 manifest 的 `alt` 可用来人工核对。
- 使用方式：卡片里把 `image` 填为 `./images/players/<slug>.jpg`；关系网络的球员档案也会自动显示对应照片（按姓名匹配 manifest）。
- **版权**：Getty Images 图片受版权保护，现有下载仅用于课程项目示意图，请勿公开传播或商用；若要公开发布，请替换为自由授权图片（如 Wikimedia Commons 的 CC 授权照片）或从 Getty 获取正式授权。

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
tennis-platform.js    个性化平台：收藏 / 每日 Quiz / 商店 / 成就 / LocalStorage 数据模型
images/players/        排名/unique_players.csv 158 名球员的 Getty 缩略图 + manifest.json
首页背景图/            首页轮播图片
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

在 Node 里用最小 DOM 桩真实执行 `app.js` 与 `tennis-platform.js` 的渲染路径，覆盖数据解析、统计、时间线、地图落点、网络图、椭圆节点布局、城市面板、球员档案、WTA 切换，以及个性化平台的收藏、取消收藏、收藏按钮渲染、探索计数、每日 Quiz 固定题目与计分、每日上限、每日限制、成就、商店兑换、导出导入与页面渲染。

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
