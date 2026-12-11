# 球场之上 · 网球地理与关系网络

数字人文导论课程项目。用 Jeff Sackmann / Tennis Abstract 的 ATP 与 WTA 单打赛果（2000—2026），做两件事：

1. **世界地图**：按赛事级别着色——大满贯 ⬤黄、1000 赛 ⬤蓝、500 赛 ⬤绿；250 及以下默认不上图，可用开关以灰色标记显示。
2. **关系网络**：把交手记录变成球员网络，支持按赛季筛选、高频球员视图与单球员自我中心视图；赛季选择与数据页同步。

排版与图形约定：全站使用**仿宋**字体；关系网络节点等角分布在椭圆轨道上，大小对应出场量、连线为直线；世界地图的城市标记按场次取较小的半径，避免遮挡底图。

首页轮播沿用原有的四张背景图。页面共三个主导航入口（数据切片 / 世界地图 / 关系网络），方法说明并入「数据切片」页底部。

## 运行

```powershell
# 本目录下
python -m http.server 8010
```

浏览器打开 <http://localhost:8010>。必须走本地 HTTP 服务，直接双击 `index.html` 会因浏览器安全策略无法读取 CSV。

## 目录

```
index.html            页面骨架（三个主页面 + 首页 + 方法说明）
styles.css            样式与级别配色
app.js                数据解析、地图、网络、筛选逻辑
首页背景图/            首页轮播图片
data/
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

在 Node 里用最小 DOM 桩真实执行 `app.js` 的渲染路径，覆盖数据解析、统计、时间线、地图落点、网络图、椭圆节点布局、城市面板、球员档案与 WTA 切换。
（本机无法把 Chrome/Edge 的无头模式外连，因此没有做真实浏览器截图；`app.js` 已通过 `node --check` 语法检查。）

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
