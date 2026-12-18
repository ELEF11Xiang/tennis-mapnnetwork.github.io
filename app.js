/* =============================================================
   球场之上 · 主脚本
   数据：data/matches_{tour}.csv、data/catalogue_{tour}.json、
        data/data_manifest.json、data/world_110m_admin_0_countries.geojson
   页面：数据切片 / 世界地图 / 关系网络（方法说明并入数据切片页）
   ============================================================= */

const SVG_NS = "http://www.w3.org/2000/svg";

const LEVELS = {
  slam:      { label: "大满贯",       short: "GS",   color: "#e6b422", group: "slam",  map: true,  rank: 0 },
  m1000:     { label: "ATP 1000",     short: "1000", color: "#3f7fbf", group: "1000",  map: true,  rank: 1 },
  w1000:     { label: "WTA 1000",     short: "1000", color: "#3f7fbf", group: "1000",  map: true,  rank: 1 },
  m500:      { label: "ATP 500",      short: "500",  color: "#4f9a63", group: "500",   map: true,  rank: 2 },
  w500:      { label: "WTA 500",      short: "500",  color: "#4f9a63", group: "500",   map: true,  rank: 2 },
  m250:      { label: "ATP 250",      short: "250",  color: "#9a9a8c", group: "250",   map: false, rank: 3 },
  w250:      { label: "WTA 250",      short: "250",  color: "#9a9a8c", group: "250",   map: false, rank: 3 },
  finals:    { label: "年终总决赛",   short: "F",    color: "#8c5aa8", group: "finals",map: false, rank: 1.5 },
  team:      { label: "团体赛",       short: "TEAM", color: "#b5764a", group: "team",  map: false, rank: 4 },
  legacy:    { label: "旧分级 T1—T5", short: "T",    color: "#b7b3a4", group: "legacy",map: false, rank: 5 },
  challenger:{ label: "挑战赛 / 低级别", short: "CH", color: "#c9c5b5", group: "other", map: false, rank: 6 },
  other:     { label: "其他",         short: "?",    color: "#c9c5b5", group: "other", map: false, rank: 6 }
};

// 供个性化平台（tennis-platform.js）读取级别标签；脚本按顺序加载，此处仅做暴露。
if (typeof window !== "undefined") window.LEVELS = LEVELS;

// 地图上可切换显示的级别组。总决赛与团体赛在数据里没有可定位的举办城市
// （总决赛仅 WTA 早期 2 城，团体赛全为主客场制），因此不提供开关，也不出现在图例中。
const MAP_GROUPS = [
  { key: "slam", label: "大满贯", color: "#e6b422", on: true },
  { key: "1000", label: "1000 赛", color: "#3f7fbf", on: true },
  { key: "500",  label: "500 赛",  color: "#4f9a63", on: true },
  { key: "250",  label: "250 及以下", color: "#9a9a8c", on: false }
];

const state = {
  tour: document.documentElement.dataset.tour === "wta" ? "wta" : "atp",
  page: document.documentElement.dataset.page || "home",
  loading: true,
  error: "",
  matches: [],
  players: new Map(),
  profiles: new Map(),
  events: new Map(),
  cities: new Map(),
  world: [],
  manifest: null,
  eventWebsites: {},
  // 单打签表清单：event id → { file, size, matches, w, h }（data/draws_manifest.json）
  draws: {},
  drawView: null,
  year: "all",
  level: "map",
  surface: "all",
  mapGroups: new Set(MAP_GROUPS.filter((g) => g.on).map((g) => g.key)),
  mapZoom: 1.12,
  mapCenter: { x: 500, y: 250 },
  mapDrag: null,
  selectedCity: "",
  hoveredCity: "",
  focusedCity: "",
  search: "",
  selectedPlayer: "",
  edgeThreshold: 2,
  // 进入“全赛季交手网络”时，为某球员的对手边单独放宽阈值，保证他的每一位对手都能显示
  focusEdgeThreshold: null,
  selectedEventId: "",
  pendingDetail: null,
  finalByTourney: new Map(),
  uniqueNames: new Set(),
  bestRanks: new Map(),
  playerByName: new Map(),
  eventPlayers: new Map(),
  cityDetailToken: 0
};

const cache = new Map();
let loadGeneration = 0;

/* ------------------------------ 个性化平台钩子 ------------------------------ */
// 平台模块（tennis-platform.js）负责收藏、答题与个人档案；这里只提供访问器与少量渲染辅助。
const PT = () => (typeof window !== "undefined" && window.Platform) ? window.Platform : null;
// 球员照片索引：images/players/manifest.json（按 排名/unique_players.csv 名单抓取的 Getty 缩略图）
const playerPhotoIndex = new Map();
function normalizePlayerName(value) {
  return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}
function loadPlayerPhotos() {
  if (playerPhotoIndex.size || typeof fetch !== "function") return;
  fetch("./images/players/manifest.json")
    .then((res) => (res.ok ? res.json() : null))
    .then((json) => {
      if (!json || !json.players) return;
      for (const [slug, info] of Object.entries(json.players)) {
        const key = normalizePlayerName(info.name || slug.replace(/-/g, " "));
        playerPhotoIndex.set(key, `./${info.file ? String(info.file).replace(/^\.?\//, "") : `images/players/${slug}.jpg`}`);
      }
      if (!state.loading) {
        renderPlayerDetail(buildStats(filteredMatches()), state.selectedPlayer);
        // 照片索引晚于个人档案数据就绪时，刷新「我的收藏」里的球员卡
        if (PT() && typeof PT().render === "function") PT().render();
      }
    })
    .catch(() => { /* 照片索引缺失不影响其它功能 */ });
}
function playerPhotoUrl(name) {
  return playerPhotoIndex.get(normalizePlayerName(name)) || "";
}
function favOn(kind, id) { const p = PT(); return p && p.isFav ? p.isFav(kind, id) : false; }
function favBtnHtml(kind, id, payload = {}) {
  const on = favOn(kind, id);
  const attrs = [`class="fav-btn${on ? " is-active" : ""}"`, `type="button"`, `data-fav="${escAttr(kind)}"`, `data-fav-id="${escAttr(id)}"`,
    `data-fav-name="${escAttr(payload.name || "")}"`, `data-fav-ioc="${escAttr(payload.ioc || "")}"`,
    `data-fav-year="${escAttr(payload.year || "")}"`, `data-fav-tour="${escAttr(payload.tour || "")}"`,
    `data-fav-tag="${escAttr(payload.tag || "")}"`, `aria-pressed="${on}"`, `title="${on ? "已收藏，点击取消" : "收藏"}"`].join(" ");
  return `<${payload.tagName || "button"} ${attrs}>${on ? "★ 已收藏" : "☆ 收藏"}</${payload.tagName || "button"}>`;
}
function escAttr(v) { return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function playerFavPayload(id, name, ioc) { return { name: name || "", ioc: ioc || "" }; }
function matchFavId(m) { return [m.tid, m.date, m.round, m.w, m.l].join("|"); }
function matchFavHtml(m) {
  return favBtnHtml("match", matchFavId(m), { name: `${m.wn} vs ${m.ln}` });
}
function eventFavHtml(e) {
  return favBtnHtml("event", e.id, { name: e.name, year: e.year, tour: e.tour || state.tour });
}
function tournamentFavId(tour, tag) { return `${tour}:${tag}`; }
function syncFavButtons() { const p = PT(); if (p && p.syncFavButtons) p.syncFavButtons(); }
/** 平台模块在收藏切换后调用：重绘依赖收藏状态的面板（不重载数据）。 */
function refreshFavViews() {
  if (state.loading) return;
  try {
    // 只在城市面板打开时重绘，避免关闭中的面板被重新填充
    const panel = byId("cityPanel");
    if (panel && !panel.hidden) renderCityDetail();
    renderPlayerDetail(buildStats(filteredMatches()), state.selectedPlayer);
    renderUnlocated();
  } catch (error) { /* 页面不可见时忽略 */ }
}
if (typeof window !== "undefined") window.__appFavRefresh = refreshFavViews;

/* ------------------------------ 工具 ------------------------------ */
const byId = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat("zh-CN").format(n);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const levelOf = (key) => LEVELS[key] || LEVELS.other;
const levelColor = (key) => levelOf(key).color;
const groupOf = (key) => levelOf(key).group;
function cityKey(city, country) {
  const normalize = (value) => String(value || "").normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, "")
    .replace(/[^A-Za-z0-9\s]/g, " ")
    .replace(/\s+/g, " ").trim().toLowerCase();
  const normalizedCountry = country === "United States of America" ? "United States" : country;
  return `${normalize(city)}|${normalize(normalizedCountry)}`;
}

function svgEl(name, attrs = {}) {
  const el = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = !quoted;
    } else if (ch === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function parseMatches(text) {
  const rows = parseCSV(text.replace(/^\uFEFF/, ""));
  const head = rows.shift() || [];
  const col = Object.fromEntries(head.map((name, index) => [name, index]));
  const matches = [];
  for (const values of rows) {
    const get = (name) => values[col[name]] || "";
    const date = get("date");
    if (date.length !== 8) continue;
    matches.push({
      tid: get("tid"), name: get("name"), level: get("level"), surface: get("surface"),
      date, year: date.slice(0, 4), round: get("round"),
      w: get("w"), wn: get("wn"), wioc: get("wioc"), wrk: get("wrk"),
      l: get("l"), ln: get("ln"), lioc: get("lioc"), lrk: get("lrk"),
      score: get("score")
    });
  }
  return matches;
}

/* ------------------------------ 数据加载 ------------------------------ */
async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} 读取失败（HTTP ${res.status}）`);
  return res.json();
}

const DATA_FILES = {
  matches: (tour) => `./data/matches_${tour}.csv`,
  catalogue: (tour) => `./data/catalogue_${tour}.json`,
  players: (tour) => `./data/players_${tour}.json`
};

// 单打签表清单（scripts/build_draws.py 生成）：一次读入，全站共用
let drawsPromise = null;
function loadDraws() {
  if (!drawsPromise) drawsPromise = fetchJSON("./data/draws_manifest.json").catch(() => ({}));
  return drawsPromise;
}
/** 某站赛事（目录事件 id）的单打签表信息；没有可画的签表时返回 null。 */
function drawOf(event) {
  if (!event) return null;
  return state.draws[event.id] || null;
}

async function fetchTour(tour) {
  if (!cache.has(tour)) {
    cache.set(tour, (async () => {
      const [csvRes, catalogue, manifest, playersRes, world, websites, uniqueText, ranksText, draws] = await Promise.all([
        fetch(DATA_FILES.matches(tour)),
        fetchJSON(DATA_FILES.catalogue(tour)),
        fetchJSON("./data/data_manifest.json"),
        fetchJSON(DATA_FILES.players(tour)).catch(() => ({ players: [] })),
        state.world.length ? Promise.resolve(null) : fetchJSON("./data/world_110m_admin_0_countries.geojson"),
        fetchJSON("./data/event_websites.json").catch(() => ({})),
        fetch("./排名/unique_players.csv").then((r) => r.ok ? r.text() : "").catch(() => ""),
        state.bestRanks.size ? Promise.resolve("") : fetch("./排名/all_years_top10.csv").then((r) => r.ok ? r.text() : "").catch(() => ""),
        loadDraws()
      ]);
      if (!csvRes.ok) throw new Error(`data/matches_${tour}.csv 读取失败（HTTP ${csvRes.status}）`);
      const matches = parseMatches(await csvRes.text());
      if (uniqueText) {
        const names = parseCSV(uniqueText.replace(/^\uFEFF/, "")).slice(1).map((r) => normalizePlayerName(r[0])).filter(Boolean);
        state.uniqueNames = new Set(names);
      }
      if (ranksText) for (const row of parseCSV(ranksText.replace(/^\uFEFF/, "")).slice(1)) {
        const [year, tourName, rank, playerName] = row;
        const key = `${String(tourName).toLowerCase()}|${normalizePlayerName(playerName)}`;
        const current = state.bestRanks.get(key);
        if (!current || Number(rank) < current.rank) state.bestRanks.set(key, { year, rank: Number(rank) });
      }
      const profiles = new Map((playersRes.players || []).map((p) => [p.id, p]));
      // 把事件目录与球员表压缩成数组，供个性化平台（Quiz 生成、My Tennis）读取
      const events = (catalogue.events || []).map((e) => ({ ...e }));
      const players = (playersRes.players || []).map((p) => ({ ...p }));
      cache.set(`${tour}-data`, { matches, events, players });
      // （平台侧通过 getTours() 读取，不直接接触 cache）
      return { matches, catalogue, manifest, world, profiles, websites, draws };
    })());
  }
  try {
    return await cache.get(tour);
  } catch (error) {
    cache.delete(tour);
    throw error;
  }
}

async function activateTour(tour, { resetState = true } = {}) {
  if (tour !== "atp" && tour !== "wta") return;
  const generation = ++loadGeneration;
  state.tour = tour;
  state.loading = true;
  state.error = "";
  updateTourLabels();
  if (resetState) {
    state.year = "all";
    state.surface = "all";
    state.level = "map";
    state.search = "";
    state.selectedPlayer = "";
    state.selectedCity = "";
    state.hoveredCity = "";
    state.focusedCity = "";
  }
  setStatusBanner(`正在读取 ${tour.toUpperCase()} 数据…`);
  try {
    const data = await fetchTour(tour);
    if (generation !== loadGeneration) return;
    state.matches = data.matches;
    state.manifest = data.manifest;
    state.profiles = data.profiles || new Map();
    state.eventWebsites = data.websites || {};
    state.draws = data.draws || {};
    if (data.world) state.world = data.world.features.filter((f) => f.geometry);
    indexPlayers();
    indexEvents(data.catalogue);
    state.loading = false;
    if (PT() && typeof PT().onDataLoaded === "function") PT().onDataLoaded();
    populateFilters();
    syncFormControls();
    // 跨巡回赛的详情跳转：数据就绪后恢复待选中的球员 / 城市 / 赛事
    const pendingEvent = state.pendingDetail && state.pendingDetail.event;
    applyPendingNetworkDetail();
    renderAll();
    if (pendingEvent) renderCityDetail();
  } catch (error) {
    if (generation !== loadGeneration) return;
    state.loading = false;
    state.error = error.message;
    setStatusBanner(`数据读取失败：${error.message}。请在本目录运行 python -m http.server 8010 后访问 http://localhost:8010，不要直接双击 index.html。`);
    if (byId("mapStatus")) byId("mapStatus").textContent = "数据尚未载入";
  }
}

function setStatusBanner(text) {
  const el = byId("dataStatus");
  if (el) el.textContent = text;
}

function indexPlayers() {
  state.players = new Map();
  for (const m of state.matches) {
    if (!state.players.has(m.w)) state.players.set(m.w, { id: m.w, name: m.wn, ioc: m.wioc });
    if (!state.players.has(m.l)) state.players.set(m.l, { id: m.l, name: m.ln, ioc: m.lioc });
  }
}

function indexEvents(catalogue) {
  state.events = new Map();
  state.eventByTourney = new Map();
  for (const event of catalogue.events) {
    state.events.set(event.id, event);
    state.eventByTourney.set(event.id.split(":").slice(1).join(":"), event);
  }
  state.cities = new Map();
  for (const city of catalogue.cities) state.cities.set(city.key, { ...city, events: [...city.events] });
  // 决赛赛果索引：城市面板的决赛记录也要能收藏（比赛收藏）
  state.finalByTourney = new Map();
  // 球员索引（来自球员档案表）：面板里的球员卡按姓名取国籍、出场次数、最佳排名与照片
  state.playerByName = new Map();
  for (const p of state.profiles.values()) state.playerByName.set(normalizePlayerName(p.name), p);
  // 赛事 → 参赛球员、出场次数与本站最好成绩
  // 成绩由各轮记录推算：决赛胜者=冠军、负者=亚军；半决赛负者=四强；四分之一决赛负者=八强……
  state.eventPlayers = new Map();
  for (const m of state.matches) {
    const key = `${m.tid}|${m.year}`;
    let tally = state.eventPlayers.get(key);
    if (!tally) state.eventPlayers.set(key, tally = new Map());
    const norm = (name) => normalizePlayerName(name);
    const wKey = norm(m.wn);
    const lKey = norm(m.ln);
    const wEntry = tally.get(wKey) || { name: m.wn, ioc: m.wioc, id: m.w, matches: 0, result: "", lead: 0 };
    wEntry.matches += 1;
    if (m.round === "F") { wEntry.result = "冠军"; wEntry.lead = 9; }
    tally.set(wKey, wEntry);
    const lEntry = tally.get(lKey) || { name: m.ln, ioc: m.lioc, id: m.l, matches: 0, result: "", lead: 0 };
    lEntry.matches += 1;
    const reached = ROUND_REACHED[m.round];
    if (reached && resultLead(reached) > lEntry.lead) { lEntry.result = reached; lEntry.lead = resultLead(reached); }
    tally.set(lKey, lEntry);
  }
  for (const m of state.matches) {
    if (m.round === "F" && !state.finalByTourney.has(m.tid)) state.finalByTourney.set(m.tid, m);
  }
}

/** 取某事件（目录事件 id = tour:tid）的决赛比赛对象，用于比赛收藏 */
function finalMatchOf(event) {
  if (!event || !state.finalByTourney) return null;
  return state.finalByTourney.get(event.id.split(":").slice(1).join(":")) || null;
}

// 巡回赛详情（城市面板）里的球员卡：与参考的“球员收藏卡”同一版式（彩色）——
// 深色卡面 + 照片相框 + 相框内顶部姓名 / 底部年终排名 + 联赛角标，卡面下方再列姓名、本站出场与收藏状态；
// 整张卡片同时是“收藏球员”按钮（data-fav），收藏状态与关系网络、My Tennis 的球员收藏共用。
const EVENT_CARD_THEMES = ["sage", "plum"];
// 城市面板里每个赛事默认先展示的球员卡数量；
// 同一面板内多张卡片在收藏切换后重绘时保持展开状态。
const EVENT_CARD_PREVIEW = 5;
const expandedEventPlayers = new Set();
// 每个赛事的「签表小图 / 球员卡」区块是否收起（按赛事 id 记，切换收藏重绘时保持）
const collapsedDraws = new Set();
const collapsedEventCards = new Set();
// 淘汰轮 -> 该轮告负者的最好成绩（半决赛告负 = 四强，八强赛告负 = 八强……）
const ROUND_REACHED = { F: "亚军", SF: "四强", QF: "八强", R16: "16强", R32: "32强", R64: "64强", R128: "128强", R256: "首轮", RR: "小组赛", ER: "小组赛" };
// 成绩从好到坏排列（冠军单独判断）；用来比较同一球员在同一站的多项结果
const RESULT_LEAD_ORDER = ["亚军", "四强", "八强", "16强", "32强", "64强", "128强", "256强", "首轮", "小组赛"];
function resultLead(result) {
  if (result === "冠军") return 9;
  const i = RESULT_LEAD_ORDER.indexOf(result);
  return i >= 0 ? 8 - i : 0;
}
/** 某站赛事（event）的球员出场统计：先按本站最好成绩（冠军 → 亚军 → 四强…），再按出场次数、姓名排序；limit 为 0 表示全部。 */
function eventPlayerList(event, limit = 16) {
  const key = `${event.id.split(":").slice(1).join(":")}|${event.year}`;
  const tally = state.eventPlayers.get(key);
  const rows = tally ? [...tally.values()] : [];
  rows.sort((a, b) => (b.lead || 0) - (a.lead || 0) || b.matches - a.matches || a.name.localeCompare(b.name));
  return limit > 0 ? rows.slice(0, limit) : rows;
}
/** 有照片的球员（球员卡）与没有照片的球员（成绩名片）分开；名片仍按成绩、出场次数排序。 */
function splitEventPlayers(event) {
  const all = eventPlayerList(event, 0);
  const photo = [];
  const plain = [];
  for (const p of all) (playerPhotoUrl(p.name) ? photo : plain).push(p);
  return { photo, plain };
}
function eventPlayerCardsHtml(event, limit) {
  const list = splitEventPlayers(event).photo;
  return (limit > 0 ? list.slice(0, limit) : list).map((p, i) => (
    playerPhotoUrl(p.name) ? eventPlayerCardHtml(p, i, state.tour) : eventResultCardHtml(p, i, state.tour)
  )).join("");
}
/** 无照片球员的「名片」：姓名 + 本站成绩（冠军/亚军/四强/八强/16强…），点击进入该球员详情与交手网络。 */
function eventResultCardHtml(p, index, tour) {
  const key = normalizePlayerName(p.name);
  const profile = state.playerByName.get(key) || {};
  const ioc = p.ioc || profile.ioc || "";
  const photo = playerPhotoUrl(p.name);
  const result = p.result || (p.lead ? "" : "参赛");
  const label = `查看 ${p.name} 的球员详情与交手网络`;
  const kind = result === "冠军" ? "champ" : result === "亚军" ? "runner" : (result === "四强" || result === "八强") ? "deep" : "plain";
  // 名片也允许收藏：星标（data-fav 由平台模块委托处理）与有照片球员卡一致
  const fav = favOn("player", p.id);
  return `<article class="event-result-card theme-${EVENT_CARD_THEMES[index % EVENT_CARD_THEMES.length]} is-${kind}" data-event-player="${escAttr(p.id)}" data-player-tour="${escAttr(tour)}">
    <button type="button" class="event-result-open" data-open-player-card aria-label="${escAttr(label)}" title="${escAttr(label)}">
      <span class="event-result-top"><span class="event-result-name">${esc(p.name)}</span>${photo ? `<img class="event-result-avatar" src="${escAttr(photo)}" alt="" loading="lazy" onerror="this.remove()">` : `<span class="event-result-avatar event-result-initial" aria-hidden="true">${esc((p.name || "?").trim().slice(0, 1).toUpperCase())}</span>`}</span>
      <span class="event-result-badge">${esc(result)}</span>
      <span class="event-result-meta"><span class="event-result-ioc">${esc(ioc || "—")}</span><span class="event-result-count">本站 ${fmt(p.matches)} 场</span></span>
    </button>
    <button type="button" class="event-player-fav event-result-fav fav-btn${fav ? " is-active" : ""}" data-fav="player" data-fav-id="${escAttr(p.id)}" data-fav-name="${escAttr(p.name)}" data-fav-ioc="${escAttr(ioc)}" data-fav-title="收藏球员" aria-pressed="${fav}" aria-label="${fav ? `取消收藏 ${p.name}` : `收藏 ${p.name}`}" title="${fav ? "已收藏，点击取消" : "收藏球员"}">${fav ? "★" : "☆"}</button>
  </article>`;
}
/* ------------------------------ 签表查看器 ------------------------------ */
// 签表是 scripts/build_draws.py 生成的 SVG（每个赛事一张，按「赛事目录 id」命名）。
// 赛事详情里点「签表」按钮 → 弹出大图查看；大图铺满舞台，可横向/纵向滚动，可缩放。
const DRAW_ZOOM_MIN = 0.25;
const DRAW_ZOOM_MAX = 3;
function ensureDrawViewer() {
  if (state.drawView) return state.drawView;
  const root = document.createElement("div");
  root.id = "drawViewer";
  root.className = "draw-viewer";
  root.hidden = true;
  root.innerHTML = `
    <div class="draw-viewer-head">
      <div class="draw-viewer-title"><strong id="drawViewerTitle"></strong><span id="drawViewerSub"></span></div>
      <div class="draw-viewer-tools">
        <button type="button" data-draw-zoom="out" aria-label="缩小">−</button>
        <span class="draw-viewer-pct" id="drawViewerPct">100%</span>
        <button type="button" data-draw-zoom="in" aria-label="放大">+</button>
        <button type="button" data-draw-zoom="reset">100%</button>
        <a class="draw-viewer-link" id="drawViewerLink" target="_blank" rel="noopener">新窗口打开原图 ↗</a>
        <button type="button" class="draw-viewer-close" data-draw-close aria-label="关闭签表">×</button>
      </div>
    </div>
    <div class="draw-viewer-stage" id="drawViewerStage"><img id="drawViewerImg" alt="单打签表"></div>`;
  document.body.appendChild(root);
  root.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest("[data-draw-close]") || t === root) { closeDrawViewer(); return; }
    const zoom = t.closest("[data-draw-zoom]");
    if (zoom) {
      const mode = zoom.dataset.drawZoom;
      const v = state.drawView;
      if (!v) return;
      const old = v.zoom;
      v.zoom = mode === "reset" ? 1 : Math.min(DRAW_ZOOM_MAX, Math.max(DRAW_ZOOM_MIN, v.zoom * (mode === "in" ? 1.25 : 0.8)));
      // 保持舞台中心的图片内容不动
      const stage = v.root.querySelector("#drawViewerStage");
      const keep = stage && old > 0 ? {
        cx: (stage.scrollLeft + stage.clientWidth / 2) / old,
        cy: (stage.scrollTop + stage.clientHeight / 2) / old
      } : null;
      applyDrawZoom();
      if (stage && keep) {
        stage.scrollLeft = Math.max(0, keep.cx * v.zoom - stage.clientWidth / 2);
        stage.scrollTop = Math.max(0, keep.cy * v.zoom - stage.clientHeight / 2);
      }
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.drawView) { e.preventDefault(); closeDrawViewer(); }
  });
  state.drawView = { root, zoom: 1, eventId: "" };
  return state.drawView;
}
function applyDrawZoom() {
  const v = state.drawView;
  if (!v) return;
  const img = v.root.querySelector("#drawViewerImg");
  const info = v.info || {};
  const baseW = info.w || img.naturalWidth || 1600;
  img.style.width = `${Math.round(baseW * v.zoom)}px`;
  img.style.height = "auto";
  const pct = v.root.querySelector("#drawViewerPct");
  if (pct) pct.textContent = `${Math.round(v.zoom * 100)}%`;
}
/** 打开时让整张签表正好适应舞台（宽度与高度取较小的比例）。 */
function fitDrawZoom(fitW, fitH) {
  const v = state.drawView;
  if (!v) return 1;
  const info = v.info || {};
  const baseW = info.w || 1600;
  const baseH = info.h || 900;
  const stage = v.root.querySelector("#drawViewerStage");
  const availW = (stage ? stage.clientWidth : window.innerWidth) - 32;
  const availH = (stage ? stage.clientHeight : window.innerHeight) - 32;
  const fit = Math.min(availW / baseW, availH / baseH);
  return Math.min(DRAW_ZOOM_MAX, Math.max(DRAW_ZOOM_MIN, fit));
}
function openDrawViewer(eventId) {
  const event = state.events.get(eventId);
  const draw = drawOf(event);
  if (!event || !draw) return;
  const v = ensureDrawViewer();
  v.eventId = eventId;
  v.info = draw;
  v.zoom = 1;
  v.root.querySelector("#drawViewerTitle").textContent = `${event.year} ${event.name} · 单打签表`;
  v.root.querySelector("#drawViewerSub").textContent = `${draw.size ? `${draw.size}签 · ` : ""}${draw.matches ? `${fmt(draw.matches)} 场有记录 · ` : ""}数据来源：Jeff Sackmann / Tennis Abstract 单打赛果`;
  const img = v.root.querySelector("#drawViewerImg");
  img.src = `./${String(draw.file).replace(/^\.?\//, "")}`;
  img.alt = `${event.year} ${event.name} 单打签表`;
  const link = v.root.querySelector("#drawViewerLink");
  link.href = img.src;
  v.root.hidden = false;
  document.body.classList.add("has-draw-viewer");
  const stage = v.root.querySelector("#drawViewerStage");
  if (stage) { stage.scrollLeft = 0; stage.scrollTop = 0; }
  // 先按「适应窗口」显示整张签表，再点 + / − 放大缩小
  v.zoom = fitDrawZoom();
  applyDrawZoom();
  // 舞台尺寸就绪后再确认一次（首帧 clientWidth 可能为 0）
  requestAnimationFrame(() => {
    if (!state.drawView || state.drawView.eventId !== eventId) return;
    const stageNow = v.root.querySelector("#drawViewerStage");
    if (stageNow && stageNow.clientWidth > 0) {
      v.zoom = fitDrawZoom();
      applyDrawZoom();
    }
  });
  v.root.querySelector("[data-draw-close]")?.focus();
}
function closeDrawViewer() {
  const v = state.drawView;
  if (!v) return;
  v.root.hidden = true;
  v.eventId = "";
  document.body.classList.remove("has-draw-viewer");
}

/** 从城市面板的球员卡进入该球员的「全赛季交手网络」：赛季设为全部赛季，在关系网络页聚焦该球员并显示其全部对手。 */
function openPlayerSeasonNetwork(playerId, tour) {
  if (!playerId) return;
  const panel = byId("cityPanel");
  if (panel) panel.hidden = true;
  expandedEventPlayers.clear();
  collapsedDraws.clear();
  collapsedEventCards.clear();
  if (PT() && PT().recordExploreCity && state.selectedCity) PT().recordExploreCity(state.selectedCity);
  state.focusEdgeThreshold = 1;
  state.focusPlayer = playerId;
  const api = PT();
  if (api && api.openPlayer) { api.openPlayer(tour || state.tour, playerId, { year: "all", seasonNetwork: true }); return; }
  // 平台模块不可用时（例如静态自检），退化为站内直接跳转
  window.setSiteTour?.(tour || state.tour);
  applyNetworkYear("all");
  state.selectedPlayer = playerId;
  window.navigateSitePage("network");
  if (!state.loading) renderNetwork(filteredMatches());
}

/** 切换某个赛事区块（签表小图 / 球员卡）的收起状态；panel 重绘后新区块自然生效。 */
function toggleCollapsed(set, eventId) {
  if (!eventId) return;
  if (set.has(eventId)) set.delete(eventId); else set.add(eventId);
}
function expandEventPlayers(button) {
  const wrap = button && button.closest && button.closest(".event-notable");
  const event = state.events.get(button.dataset.eventPlayers || "");
  if (!wrap || !event) return;
  expandedEventPlayers.add(event.id);
  const limit = Math.max(0, Number(button.dataset.eventLimit) || 0);
  const grid = document.createElement("div");
  grid.className = "event-player-grid";
  grid.innerHTML = eventPlayerCardsHtml(event, limit);
  const old = wrap.querySelector(".event-player-grid");
  if (old && old.parentNode) old.parentNode.replaceChild(grid, old); else wrap.insertBefore(grid, button);
  button.hidden = true;
}
function eventPlayerMetaHtml(p, tour) {
  const key = normalizePlayerName(p.name);
  const profile = state.playerByName.get(key) || {};
  const ioc = p.ioc || profile.ioc || "";
  const photo = playerPhotoUrl(p.name);
  const rank = state.bestRanks.get(`${tour}|${key}`);
  const best = rank ? `${rank.year} 年终第 ${rank.rank} 名` : "年终排名未收录";
  const fav = favOn("player", p.id);
  // 整张卡片打开该球员的「全赛季交手网络」（与球员档案里查看对手网络的行为一致）；
  // 收藏另由卡片右下角的星标按钮完成（data-fav 由平台模块委托处理）。
  const label = `查看 ${p.name} 的全赛季交手网络`;
  return { ioc, fav, label, best, photo };
}
function eventPlayerCardHtml(p, index, tour) {
  const { ioc, fav, label, best, photo } = eventPlayerMetaHtml(p, tour);
  return `<article class="event-player-card theme-${EVENT_CARD_THEMES[index % EVENT_CARD_THEMES.length]}" data-event-player="${escAttr(p.id)}" data-player-tour="${escAttr(tour)}">
    <button type="button" class="event-player-open" data-open-player-card aria-label="${escAttr(label)}" title="${escAttr(label)}">
      <span class="event-player-photo">${photo ? `<img src="${escAttr(photo)}" alt="${escAttr(p.name)}" loading="lazy" onerror="this.remove()">` : `<span class="event-player-initial" aria-hidden="true">${esc((p.name || "?").trim().slice(0, 1).toUpperCase())}</span>`}<span class="event-player-name">${esc(p.name)}</span><span class="event-player-rank">${esc(best)}</span><b class="event-player-tour">${esc(tour.toUpperCase())}</b></span>
      <span class="event-player-meta"><span class="event-player-en">${esc(p.name)}</span><span class="event-player-count">本站 ${fmt(p.matches)} 场</span></span>
    </button>
    <button type="button" class="event-player-fav fav-btn${fav ? " is-active" : ""}" data-fav="player" data-fav-id="${escAttr(p.id)}" data-fav-name="${escAttr(p.name)}" data-fav-ioc="${escAttr(ioc)}" data-fav-title="收藏球员" aria-pressed="${fav}" aria-label="${fav ? `取消收藏 ${p.name}` : `收藏 ${p.name}`}" title="${fav ? "已收藏，点击取消" : "收藏球员"}">${fav ? "★" : "☆"}</button>
  </article>`;
}

/* ------------------------------ 筛选 ------------------------------ */
function matchInLevelGroup(m, levelFilter) {
  if (levelFilter === "all") return true;
  if (levelFilter === "map") return levelOf(m.level).map;
  if (levelFilter === "slam") return m.level === "slam";
  if (levelFilter === "1000") return m.level === "m1000" || m.level === "w1000";
  if (levelFilter === "500") return m.level === "m500" || m.level === "w500";
  if (levelFilter === "250") return m.level === "m250" || m.level === "w250";
  return true;
}

function filteredMatches() {
  return state.matches.filter((m) =>
    (state.year === "all" || m.year === state.year) &&
    (state.surface === "all" || m.surface === state.surface) &&
    matchInLevelGroup(m, state.level));
}

function mapLevelMatches(event) {
  if (state.level === "map") return levelOf(event.level).map || groupOf(event.level) === "250";
  return matchInLevelGroup(event, state.level);
}

function mapScopeMatches(event) {
  return (state.year === "all" || String(event.year) === state.year) &&
    mapLevelMatches(event) &&
    (state.surface === "all" || event.surface === state.surface);
}

function filteredEvents() {
  const events = [];
  for (const event of state.events.values()) {
    if (!mapScopeMatches(event)) continue;
    if (event.lat === null || event.lon === null) continue;
    if (!state.mapGroups.has(groupOf(event.level))) continue;
    events.push(event);
  }
  return events;
}

/** 地图标记只绘制“城市 + 级别组”的最高级别色；目录里低级别城市也能被看到，
 *  但城市卡片仍是“这张地图上有什么”，由开关控制。这里单独给出“当前可见于地图”的事件集合。 */
function eventsVisibleOnMap() {
  return [...state.events.values()].filter((event) => {
    if (!mapScopeMatches(event)) return false;
    if (!state.mapGroups.has(groupOf(event.level))) return false;
    return true;
  });
}

/* ------------------------------ 数据切片 ------------------------------ */
function populateFilters() {
  const years = [...new Set(state.matches.map((m) => m.year))].sort();
  const options = `<option value="all">全部赛季</option>` + years.map((y) => `<option value="${y}">${y} 赛季</option>`).join("");
  for (const id of ["seasonFilter", "networkSeasonFilter"]) {
    const select = byId(id);
    select.innerHTML = options;
    select.value = state.year;
  }
  const note = byId("statMatchesNote");
  const mf = state.manifest?.tours?.[state.tour];
  if (note && mf) {
    note.textContent = `已排除 ${fmt(mf.walkovers_excluded)} 条 W/O 弃权；${fmt(mf.retired_included)} 条退赛记录按源数据保留`;
  }
}

function syncFormControls() {
  byId("seasonFilter").value = state.year;
  byId("networkSeasonFilter").value = state.year;
  byId("levelFilter").value = state.level;
  byId("surfaceFilter").value = state.surface;
  byId("networkSearch").value = state.search;
  byId("showMinor").checked = state.mapGroups.has("250");
  byId("edgeThreshold").value = String(state.edgeThreshold);
  byId("edgeThresholdValue").textContent = String(state.edgeThreshold);
}

function buildStats(matches) {
  const players = new Map();
  const pairs = new Map();
  for (const m of matches) {
    for (const [id, name, ioc, win] of [[m.w, m.wn, m.wioc, 1], [m.l, m.ln, m.lioc, 0]]) {
      let p = players.get(id);
      if (!p) {
        p = { id, name, ioc, appearances: 0, wins: 0, opponents: new Set() };
        players.set(id, p);
      }
      p.appearances += 1;
      p.wins += win;
      p.opponents.add(id === m.w ? m.l : m.w);
    }
    const [a, b] = m.w < m.l ? [m.w, m.l] : [m.l, m.w];
    const key = `${a}|${b}`;
    let pair = pairs.get(key);
    if (!pair) { pair = { a, b, count: 0, last: "" }; pairs.set(key, pair); }
    pair.count += 1;
    if (m.date > pair.last) pair.last = m.date;
  }
  return { players, pairs };
}

function renderStats(matches, stats) {
  byId("statMatches").textContent = fmt(matches.length);
  byId("statPlayers").textContent = fmt(stats.players.size);
  byId("statEvents").textContent = fmt(filteredEvents().length);
  byId("statRivalries").textContent = fmt([...stats.pairs.values()].filter((p) => p.count >= 3).length);
  const levelText = { all: "全部级别", map: "地图级别", slam: "仅大满贯", "1000": "仅 1000 赛", "500": "仅 500 赛", "250": "仅 250 赛" }[state.level] || state.level;
  byId("filterCaption").textContent = `${state.year === "all" ? "全部赛季" : state.year + " 赛季"} · ${levelText} · ${state.surface === "all" ? "全部场地" : state.surface} · ${fmt(matches.length)} 场`;
}

function renderTimeline(matches) {
  const svg = byId("seasonChart");
  const years = Array.from({ length: 2026 - 2000 + 1 }, (_, i) => String(2000 + i));
  const counts = years.map((y) => matches.filter((m) => m.year === y).length);
  const max = Math.max(...counts, 1);
  const W = 1200, top = 26, bottom = 210, left = 40, right = 10;
  const slot = (W - left - right) / years.length;
  const bar = slot * 0.62;
  const parts = [];
  for (const f of [0, 0.5, 1]) {
    const y = bottom - (bottom - top) * f;
    parts.push(`<line class="chart-gridline" x1="${left}" x2="${W - right}" y1="${y}" y2="${y}"></line>`);
    parts.push(`<text class="chart-axis" x="${left - 8}" y="${y + 4}" text-anchor="end">${f ? fmt(Math.round(max * f)) : "0"}</text>`);
  }
  years.forEach((year, i) => {
    const h = (bottom - top) * counts[i] / max;
    const x = left + i * slot + (slot - bar) / 2;
    const y = bottom - h;
    const active = state.year === year ? " is-active" : "";
    parts.push(`<g class="timeline-item${active}" data-year="${year}" tabindex="0" role="button" aria-label="${year} 赛季，${counts[i]} 场">
      <rect class="chart-hit" x="${left + i * slot}" y="${top}" width="${slot}" height="${bottom - top + 26}" fill="transparent"></rect>
      <rect class="chart-bar" x="${x}" y="${y}" width="${bar}" height="${Math.max(h, 0)}" rx="1.5"></rect>
      <text class="chart-value" x="${x + bar / 2}" y="${y - 5}" text-anchor="middle">${counts[i] >= 1000 ? Math.round(counts[i] / 100) / 10 + "k" : counts[i]}</text>
      <text class="chart-year" x="${x + bar / 2}" y="${bottom + 20}" text-anchor="middle">${year.slice(2)}</text>
      <title>${year}：${fmt(counts[i])} 场</title>
    </g>`);
  });
  svg.innerHTML = parts.join("");
  svg.querySelectorAll(".timeline-item").forEach((g) => {
    const go = () => {
      state.year = state.year === g.dataset.year ? "all" : g.dataset.year;
      byId("seasonFilter").value = state.year;
      byId("networkSeasonFilter").value = state.year;
      renderAll();
    };
    g.addEventListener("click", go);
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });

  const gap = byId("dataGapNotice");
  const mf = state.manifest?.tours?.[state.tour];
  if (mf && mf.coverage_end) {
    const end = mf.coverage_end;
    const endLabel = `${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}`;
    if (mf.last_year_months_missing?.length) {
      gap.hidden = false;
      gap.textContent = `${mf.tour.toUpperCase()} 数据止于 ${endLabel}，${end.slice(0, 4)} 年 6 月及之后的赛季记录尚未进入本地文件；运行 scripts/build_data.py 重新合并后可补齐。`;
    } else {
      gap.hidden = true;
    }
  }
}

function renderLevelBars(matches) {
  const counts = new Map();
  for (const m of matches) counts.set(m.level, (counts.get(m.level) || 0) + 1);
  const total = matches.length || 1;
  const order = ["slam", "m1000", "w1000", "m500", "w500", "m250", "w250", "finals", "legacy", "team", "challenger", "other"];
  const rows = order.filter((k) => counts.get(k)).map((k) => {
    const info = levelOf(k);
    const value = counts.get(k);
    const pct = value / total * 100;
    return `<div class="level-bar${info.map ? "" : " is-hidden-level"}">
      <span class="level-name"><i style="background:${info.color}"></i>${esc(info.label)}</span>
      <span class="level-track"><span class="level-fill" style="width:${pct.toFixed(1)}%;background:${info.color}"></span></span>
      <span class="level-value">${fmt(value)}</span>
    </div>`;
  }).join("");
  byId("levelBars").innerHTML = rows || '<p class="chart-description">当前筛选下没有赛果。</p>';
}

function renderInsight(stats) {
  const top = [...stats.pairs.values()].sort((a, b) => b.count - a.count)[0];
  const title = byId("insightTitle");
  const text = byId("insightText");
  if (!top) {
    title.textContent = "级别是地图的颜色来源";
    text.textContent = "当前筛选下暂无可呈现的交手记录，试试更换赛季或级别。";
    return;
  }
  const a = state.players.get(top.a);
  const b = state.players.get(top.b);
  title.textContent = `${a?.name || "?"} × ${b?.name || "?"}`;
  text.textContent = `在当前筛选范围内交手 ${top.count} 场，是出现频次最高的组合。高频相遇说明两人长期处于同一赛段，但不代表场外关系，也不等于势均力敌。`;
}

/* ------------------------------ 世界地图 ------------------------------ */
const MAP_W = 1000, MAP_H = 500, MIN_ZOOM = 1, MAX_ZOOM = 9;
const project = (lon, lat) => [((lon + 180) / 360) * MAP_W, ((90 - lat) / 180) * MAP_H];

function currentView() {
  const w = MAP_W / state.mapZoom, h = MAP_H / state.mapZoom;
  const x = Math.min(Math.max(state.mapCenter.x - w / 2, 0), MAP_W - w);
  const y = Math.min(Math.max(state.mapCenter.y - h / 2, 0), MAP_H - h);
  return { x, y, width: w, height: h };
}

function geometryPath(geometry) {
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polys.map((poly) => poly[0].map((c, i) => {
    const [x, y] = project(c[0], c[1]);
    return `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join("") + "Z").join("");
}

function mapGroupOn(level) {
  return state.mapGroups.has(groupOf(level));
}

function cityDisplayLevel(cityEvents) {
  // 城市标记颜色取该城市当前可见的最高级别
  const sorted = [...cityEvents].sort((a, b) => levelOf(a.level).rank - levelOf(b.level).rank);
  return sorted[0]?.level || "other";
}

function renderMap() {
  const svg = byId("worldMap");
  if (!svg || !state.world.length) return;
  const events = filteredEvents();
  const view = currentView();
  svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.width} ${view.height}`);
  svg.replaceChildren();

  for (const feature of state.world) {
    svg.append(svgEl("path", { class: "country-shape", d: geometryPath(feature.geometry), "aria-hidden": "true" }));
  }

  // 城市聚合：同一城市同组级别合并，不同级别用胶囊形标记并排
  const byCity = new Map();
  for (const event of events) {
    const key = cityKey(event.city, event.country);
    if (!byCity.has(key)) byCity.set(key, []);
    byCity.get(key).push(event);
  }

  const scale = 1 / state.mapZoom;
  const markers = [];
  for (const [key, cityEvents] of byCity) {
    const groups = new Map();
    for (const e of cityEvents) {
      const g = groupOf(e.level);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(e);
    }
    const [x, y] = project(cityEvents[0].lon, cityEvents[0].lat);
    const entries = [...groups.entries()].sort((a, b) => levelOf(a[1][0].level).rank - levelOf(b[1][0].level).rank);
    const mostRecent = cityEvents.reduce((best, e) => (e.year > best.year ? e : best), cityEvents[0]);
    const matches = cityEvents.reduce((sum, e) => sum + e.matches, 0);
    const radius = Math.max(2.1, Math.min(2.6 + Math.sqrt(matches) * 0.24, 7.5)) * scale;
    const selected = state.selectedCity === key;

    const g = svgEl("g", {
      class: `city-marker${selected ? " is-selected" : ""}`,
      "data-city-key": key,
      tabindex: "0",
      role: "button",
      "aria-pressed": String(selected),
      "aria-label": `${mostRecent.city}, ${mostRecent.country}：${cityEvents.length} 个赛事`
    });
    const title = svgEl("title");
    title.textContent = `${mostRecent.city}, ${mostRecent.country} · ${entries.map(([grp, list]) => `${grp}（${list.length}）`).join(" · ")}`;
    g.append(title);

    if (entries.length === 1) {
      g.append(svgEl("circle", {
        class: "marker-dot", cx: x, cy: y, r: radius, fill: levelColor(entries[0][1][0].level)
      }));
    } else {
      // 同城多级别：横向胶囊，每段一个级别色
      const segW = radius * 1.6;
      const totalW = segW * entries.length;
      let offset = -totalW / 2;
      for (const [, list] of entries) {
        g.append(svgEl("rect", {
          class: "marker-pill", x: (x + offset).toFixed(2), y: (y - radius * 0.62).toFixed(2),
          width: segW.toFixed(2), height: (radius * 1.24).toFixed(2), rx: (radius * 0.62).toFixed(2),
          fill: levelColor(list[0].level)
        }));
        offset += segW;
      }
    }
    g.append(svgEl("circle", { class: "marker-hit", cx: x, cy: y, r: Math.max(radius * 1.4 + 3 * scale, 8 * scale), fill: "transparent" }));
    g.addEventListener("click", () => selectCity(key));
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectCity(key); } });
    markers.push(g);
  }
  for (const g of markers) svg.append(g);

  // 图例状态
  document.querySelectorAll("#mapLegend span").forEach((span) => {
    span.dataset.on = String(state.mapGroups.has(span.dataset.group));
  });

  const citiesCount = byCity.size;
  const total = [...state.events.values()].filter((e) =>
    mapScopeMatches(e) && state.mapGroups.has(groupOf(e.level))).length;
  const unlocated = total - events.length;
  byId("mapStatus").textContent = `${state.tour.toUpperCase()} · ${fmt(events.length)} 个赛事落点于 ${citiesCount} 个城市 · 当前筛选内另有 ${fmt(unlocated)} 个未定位`;
  renderUnlocated();
}

function renderUnlocated() {
  const all = [...state.events.values()].filter((e) =>
    mapScopeMatches(e) && state.mapGroups.has(groupOf(e.level)) && (e.lat === null || e.lon === null));
  byId("unlocatedCount").textContent = `${fmt(all.length)} 个`;
  const list = byId("unlocatedList");
  if (!all.length) {
    list.innerHTML = '<p class="unlocated-empty">当前筛选下所有赛事都能在地图上定位。</p>';
    return;
  }
  const sorted = all.sort((a, b) => (b.year - a.year) || a.name.localeCompare(b.name)).slice(0, 60);
  list.innerHTML = sorted.map((e) => `<div class="unlocated-item"><span>${esc(e.name)}</span><span>${esc(levelOf(e.level).label)}</span><span>${esc(e.year)}</span>${eventFavHtml(e)}</div>`).join("");
}

function selectCity(key, toggle = true) {
  state.selectedCity = toggle && state.selectedCity === key ? "" : key;
  state.selectedEventId = "";
  if (state.selectedCity && PT() && PT().recordExploreCity) { PT().recordExploreCity(key); syncFavButtons(); }
  const city = state.cities.get(key);
  if (city) {
    const [x, y] = project(city.lon, city.lat);
    if (state.mapZoom < 3) {
      state.mapZoom = 3.4;
      state.mapCenter = { x, y };
    }
  }
  renderMap();
  renderCityDetail();
  const panel = byId("cityPanel");
  if (panel) panel.hidden = !state.selectedCity;
  document.querySelectorAll(".city-marker").forEach((g) => {
    g.classList.toggle("is-selected", g.dataset.cityKey === state.selectedCity);
    g.setAttribute("aria-pressed", String(g.dataset.cityKey === state.selectedCity));
  });
}

// 官网链接只在大满贯 / 1000 / 500 赛事上展示；250 及以下（含旧分级）不显示。
function eventWebsite(event) {
  const group = groupOf(event.level);
  if (group !== "slam" && group !== "1000" && group !== "500") return null;
  const sites = state.eventWebsites || {};
  return sites[`${event.catalogue}|${state.tour}`] || sites[event.catalogue] || null;
}

// 提供给收藏面板：按目录赛事名称及 ATP/WTA 覆盖项查找官方网站。
if (typeof window !== "undefined") window.getTournamentWebsite = (tag, tour) => {
  const sites = state.eventWebsites || {};
  return sites[`${tag}|${tour}`] || sites[tag] || null;
};

function renderCityDetail() {
  const box = byId("cityDetail");
  const key = state.selectedCity;
  if (!key) {
    box.innerHTML = '<p class="placeholder">在地图上选择城市，或从同城赛事列表进入。选择后会显示当前筛选下该城市的赛事、级别与冠军。</p>';
    return;
  }
  const city = state.cities.get(key);
  if (!city) { box.innerHTML = '<p class="placeholder">该城市暂无可展示的赛事。</p>'; return; }
  const events = [...state.events.values()]
    .filter((e) => cityKey(e.city, e.country) === key &&
      mapScopeMatches(e) && mapGroupOn(e.level))
    .sort((a, b) => (b.year - a.year) || a.name.localeCompare(b.name))
    .slice(0, 12);
  if (!events.length) {
    const hidden = [...state.events.values()].filter((e) => cityKey(e.city, e.country) === key &&
      mapScopeMatches(e));
    box.innerHTML = `<h3 class="city-heading">${esc(city.city)}</h3><p class="city-sub">${esc(city.country)}</p>` +
      (hidden.length
        ? `<p class="placeholder">这座城市当前只有 ${esc(levelOf(hidden[0].level).label)} 赛事，已被级别开关隐藏。打开「显示 250 及以下」即可查看。</p>`
        : '<p class="placeholder">当前年份、级别与场地筛选下，这座城市没有可见赛事。</p>');
    return;
  }
  // 赛事系列（同一 catalogue tag 的历届赛事）收藏
  const seriesByTag = new Map();
  for (const e of events) if (e.catalogue) seriesByTag.set(e.catalogue, e);
  const seriesRows = seriesByTag.size > 0 ? `<div class="series-row">赛事系列：${[...seriesByTag.values()].map((e) => {
    const id = tournamentFavId(state.tour, e.catalogue);
    const on = favOn("tournament", id);
    const website = eventWebsite(e);
    return `<span class="series-chip"><button type="button" class="fav-btn series-fav${on ? " is-active" : ""}" data-fav="tournament" data-fav-text data-fav-id="${escAttr(id)}" data-fav-name="${escAttr(e.catalogue)}" data-fav-tag="${escAttr(e.catalogue)}" data-fav-tour="${escAttr(state.tour)}" aria-pressed="${on}" title="${on ? "已收藏赛事系列" : "收藏赛事系列"}">${on ? "★" : "☆"}</button>${esc(e.catalogue)}${website ? `<a class="series-website" href="${escAttr(website.url)}" target="_blank" rel="noopener noreferrer" title="${escAttr(website.name || "巡回赛官方网站")}">官网 ↗</a>` : ""}</span>`;
  }).join("")}</div>` : "";
  const rows = events.map((e) => {
    const info = levelOf(e.level);
    const date = `${e.start.slice(0, 4)}-${e.start.slice(4, 6)}-${e.start.slice(6, 8)}`;
    // 决赛记录本身也可以收藏（比赛收藏键 = tid|date|round|w|l）
    const finalMatch = e.champion ? finalMatchOf(e) : null;
    const champ = e.champion
      ? `<p class="city-champion"><b>冠军</b> ${esc(e.champion)}${e.runner_up ? ` · 胜 ${esc(e.runner_up)}` : ""}${finalMatch ? matchFavHtml(finalMatch) : ""}</p><p class="city-event-meta">${esc(e.final_score || "比分未收录")}</p>`
      : '<p class="city-empty">未收录决赛记录</p>';
    const totalPlayers = eventPlayerList(e, 0).length;
    const { photo: photoPlayers, plain: plainPlayers } = splitEventPlayers(e);
    const cardLimit = photoPlayers.length ? Math.max(EVENT_CARD_PREVIEW, Math.min(24, photoPlayers.length)) : 0;
    const expanded = expandedEventPlayers.has(e.id);
    const shown = expanded ? photoPlayers.length : Math.min(EVENT_CARD_PREVIEW, photoPlayers.length);
    const cardsCollapsed = collapsedEventCards.has(e.id);
    const drawCollapsed = collapsedDraws.has(e.id);
    const draw = drawOf(e);
    // 签表小图：放在球员卡上方；点小图打开大图查看器（与「签表」按钮同一行为）。
    const drawThumb = draw ? `<div class="event-draw-head"><button type="button" class="event-draw-toggle" data-toggle-draw="${escAttr(e.id)}" aria-expanded="${!drawCollapsed}" title="${drawCollapsed ? "展开签表小图" : "收起签表小图"}">${drawCollapsed ? "▸" : "▾"} 签表${draw.size ? ` · ${draw.size}签` : ""}${draw.matches ? ` · ${fmt(draw.matches)} 场` : ""}</button><button type="button" class="draw-open" data-draw-open="${escAttr(e.id)}" title="查看 ${escAttr(e.year)} ${escAttr(e.name)} 单打签表大图"><span aria-hidden="true">⤢</span> 放大查看</button></div>${drawCollapsed ? "" : `<button type="button" class="event-draw-thumb" data-draw-thumb="${escAttr(e.id)}" title="点击查看 ${escAttr(e.year)} ${escAttr(e.name)} 单打签表大图" aria-label="查看 ${escAttr(e.year)} ${escAttr(e.name)} 单打签表大图"><img src="./${escAttr(String(draw.file).replace(/^\.?\//, ""))}" alt="${escAttr(e.year)} ${escAttr(e.name)} 单打签表小图" loading="lazy"><span class="event-draw-thumb-cap">${esc(e.year)} ${esc(e.name)} · 单打签表${draw.size ? ` · ${draw.size}签` : ""}</span><span class="event-draw-thumb-zoom" aria-hidden="true">点击放大 ⤢</span></button>`}` : "";
    // 球员卡区块：有照片的球员用照片卡；没有照片的球员用「名片」（姓名 + 本站成绩），点击同样进入球员详情/交手网络。
    const cardsHead = `<div class="event-cards-head"><button type="button" class="event-cards-toggle" data-toggle-event-cards="${escAttr(e.id)}" aria-expanded="${!cardsCollapsed}" title="${cardsCollapsed ? "展开球员卡" : "收起球员卡"}">${cardsCollapsed ? "▸" : "▾"} 本站球员 · 共 ${fmt(totalPlayers)} 位</button>${photoPlayers.length ? `<span class="event-cards-legend">照片卡 ${fmt(photoPlayers.length)} 位 · 名片 ${fmt(plainPlayers.length)} 位</span>` : ""}</div>`;
    const photoGrid = photoPlayers.length ? `<div class="event-player-grid">${eventPlayerCardsHtml(e, shown)}</div><button type="button" class="event-player-more" data-event-players="${escAttr(e.id)}" data-event-limit="${cardLimit}"${shown >= photoPlayers.length || expanded ? " hidden" : ""}>展开更多照片卡 · 共 ${fmt(photoPlayers.length)} 位 ↓</button>` : "";
    const plainGrid = plainPlayers.length ? `<div class="event-result-grid" data-event-results>${plainPlayers.map((p, i) => eventResultCardHtml(p, i, state.tour)).join("")}</div>` : "";
    const notable = (photoPlayers.length || plainPlayers.length)
      ? `<div class="event-notable${cardsCollapsed ? " is-collapsed" : ""}">${cardsHead}${cardsCollapsed ? "" : `<div class="event-cards-body">${photoGrid}${plainGrid}</div>`}</div>` : "";
    return `<div class="city-event${state.selectedEventId === e.id ? " is-focused" : ""}" data-event-id="${escAttr(e.id)}">
      <div class="city-event-head"><strong>${esc(e.name)}</strong><span class="city-event-tags"><span class="level-tag" style="background:${info.color}">${esc(info.label)}</span></span></div>
      <p class="city-event-meta"><span>${esc(e.year)}</span> · <span>${esc(date)}</span> · <span>${esc(e.surface || "场地未知")}</span> · <span>${fmt(e.matches)} 场</span></p>
      ${champ}${drawThumb}${notable}
    </div>`;
  }).join("");
  box.innerHTML = `<h3 class="city-heading">${esc(city.city)}</h3><p class="city-sub">${esc(city.country)} · 当前可见 ${events.length} 个赛事 · 点击 ☆ 收藏赛事 · 点击签表小图或球员卡查看详情</p>${seriesRows}${rows}`;
  if (state.selectedEventId) {
    const target = box.querySelector(".city-event.is-focused");
    if (target && target.scrollIntoView) target.scrollIntoView({ block: "nearest" });
  }
  // 球员卡与赛事系列的收藏状态由平台模块保管，这里只负责重绘；平台模块在收藏切换后调用 refreshFavViews()
  syncFavButtons();
}

// 从 My Tennis 等页面跳转来：选中城市并展示对应赛事
function openEventInMap(eventId) {
  const event = state.events.get(eventId);
  if (!event) return false;
  state.selectedEventId = eventId;
  // 目标赛事若属于 250 及以下（需要地图开关才显示），自动打开开关以便看到它
  if (groupOf(event.level) === "250" && !state.mapGroups.has("250")) {
    state.mapGroups.add("250");
    const showMinor = byId("showMinor");
    if (showMinor) showMinor.checked = true;
  }
  const key = cityKey(event.city, event.country);
  state.selectedCity = key;
  state.focusedCity = key;
  if (PT() && PT().recordExploreCity) PT().recordExploreCity(key);
  if (event.lat !== null && event.lon !== null) {
    const [x, y] = project(event.lon, event.lat);
    state.mapZoom = Math.max(state.mapZoom, 3.4);
    state.mapCenter = { x, y };
  }
  renderMap();
  renderCityDetail();
  const panel = byId("cityPanel");
  if (panel) panel.hidden = false;
  return true;
}

function initMapSearch() {
  byId("citySearchButton").addEventListener("click", () => {
    const query = byId("citySearch").value.trim().toLowerCase();
    const status = byId("citySearchStatus");
    if (!query) { status.textContent = "请输入城市名"; return; }
    const found = [...state.cities.values()].filter((c) =>
      c.city.toLowerCase() === query || `${c.city}, ${c.country}`.toLowerCase().includes(query));
    if (!found.length) { status.textContent = "未找到已定位城市"; return; }
    state.mapZoom = Math.max(state.mapZoom, 3.2);
    state.mapCenter = { ...{ x: project(found[0].lon, found[0].lat)[0], y: project(found[0].lon, found[0].lat)[1] } };
    status.textContent = `已定位：${found[0].city}`;
    selectCity(found[0].key, false);
  });
  byId("citySearch").addEventListener("keydown", (e) => { if (e.key === "Enter") byId("citySearchButton").click(); });
}

function initMap() {
  byId("cityPanelClose")?.addEventListener("click", () => { state.selectedCity = ""; state.selectedEventId = ""; expandedEventPlayers.clear(); collapsedDraws.clear(); collapsedEventCards.clear(); byId("cityPanel").hidden = true; renderMap(); });
  // 事件委托：球员卡“展开更多”按钮与区块收起/展开（面板内容会反复重绘）
  byId("cityDetail")?.addEventListener("click", (e) => {
    const target = e.target;
    if (!target || !target.closest) return;
    const more = target.closest("[data-event-players]");
    if (more) { expandEventPlayers(more); return; }
    const drawToggle = target.closest("[data-toggle-draw]");
    if (drawToggle) { toggleCollapsed(collapsedDraws, drawToggle.dataset.toggleDraw); renderCityDetail(); return; }
    const cardsToggle = target.closest("[data-toggle-event-cards]");
    if (cardsToggle) { toggleCollapsed(collapsedEventCards, cardsToggle.dataset.toggleEventCards); renderCityDetail(); return; }
    const thumb = target.closest("[data-draw-thumb]");
    if (thumb) { openDrawViewer(thumb.dataset.drawThumb); return; }
    const drawBtn = target.closest("[data-draw-open]");
    if (drawBtn) { openDrawViewer(drawBtn.dataset.drawOpen); return; }
    // 点击球员卡本体 → 进入该球员的「全赛季交手网络」（赛季 = 全部赛季）；
    // 卡片角落的收藏星标由平台模块的 data-fav 委托处理，不进入网络。
    const card = target.closest("[data-event-player]");
    if (card && !target.closest("[data-fav]")) {
      openPlayerSeasonNetwork(card.dataset.eventPlayer, card.dataset.playerTour || state.tour);
    }
  });
  const svg = byId("worldMap");
  const zoom = (factor) => {
    state.mapZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, state.mapZoom * factor));
    renderMap();
  };
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const oldView = currentView();
    const rect = svg.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const anchorX = oldView.x + rx * oldView.width;
    const anchorY = oldView.y + ry * oldView.height;
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, state.mapZoom * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
    const nextWidth = MAP_W / nextZoom;
    const nextHeight = MAP_H / nextZoom;
    state.mapZoom = nextZoom;
    state.mapCenter = { x: anchorX + (0.5 - rx) * nextWidth, y: anchorY + (0.5 - ry) * nextHeight };
    renderMap();
  }, { passive: false });
  byId("mapZoomIn").addEventListener("click", () => zoom(1.4));
  byId("mapZoomOut").addEventListener("click", () => zoom(1 / 1.4));
  byId("mapReset").addEventListener("click", () => {
    state.mapZoom = 1.12;
    state.mapCenter = { x: MAP_W / 2, y: MAP_H / 2 };
    state.selectedCity = "";
    renderMap();
    renderCityDetail();
  });
  svg.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0 || e.target.closest(".city-marker")) return;
    state.mapDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, center: { ...state.mapCenter }, view: currentView() };
    svg.setPointerCapture(e.pointerId);
    svg.classList.add("is-dragging");
  });
  svg.addEventListener("pointermove", (e) => {
    if (!state.mapDrag || state.mapDrag.id !== e.pointerId) return;
    const rect = svg.getBoundingClientRect();
    const dx = (e.clientX - state.mapDrag.x) * state.mapDrag.view.width / rect.width;
    const dy = (e.clientY - state.mapDrag.y) * state.mapDrag.view.height / rect.height;
    state.mapCenter = { x: state.mapDrag.center.x - dx, y: state.mapDrag.center.y - dy };
    renderMap();
  });
  const end = (e) => {
    if (!state.mapDrag || state.mapDrag.id !== e.pointerId) return;
    state.mapDrag = null;
    svg.classList.remove("is-dragging");
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
  byId("showMinor").addEventListener("change", (e) => {
    if (e.target.checked) state.mapGroups.add("250");
    else state.mapGroups.delete("250");
    renderMap();
    renderStats(filteredMatches(), buildStats(filteredMatches()));
  });
  initMapSearch();
}

/* ------------------------------ 关系网络 ------------------------------ */
function renderNetwork(matches) {
  const svg = byId("networkGraph");
  const stats = buildStats(matches);
  const query = state.search.trim().toLowerCase();
  const ranked = [...stats.players.values()].sort((a, b) => b.appearances - a.appearances || a.name.localeCompare(b.name));

  let selected = "";
  if (state.selectedPlayer && stats.players.has(state.selectedPlayer)) selected = state.selectedPlayer;
  if (query) {
    const found = ranked.find((p) => p.name.toLowerCase().includes(query));
    if (found) { selected = found.id; state.selectedPlayer = found.id; }
  }

  let visibleIds = new Set();
  let edges = [];
  // “全赛季交手网络”模式：聚焦某球员并列出当前全部赛季内他的每一位对手（不受连线阈值限制）。
  // 对手按交手次数排序取前 MAX_SEASON_OPPONENTS 位，保证长时间跨度的“全赛季”网络仍可读。
  const seasonFocus = Boolean(selected) && state.focusEdgeThreshold !== null && state.focusPlayer === selected;
  const focusMin = seasonFocus ? Number(state.focusEdgeThreshold) : state.edgeThreshold;
  // 椭圆图能清晰容纳的节点数上限（1 位焦点球员 + 最多 30 位对手）：全赛季对手多时按交手次数取前 30 位
  const MAX_SEASON_OPPONENTS = 30;
  if (selected) {
    visibleIds.add(selected);
    const allOpponents = [...stats.pairs.values()]
      .filter((p) => (p.a === selected || p.b === selected) && p.count >= focusMin)
      .sort((a, b) => b.count - a.count);
    const opponentCap = seasonFocus ? MAX_SEASON_OPPONENTS : 24;
    const neighbours = allOpponents.slice(0, opponentCap);
    // 供渲染下方的说明文字使用（本轮 else 分支与 seasonFocus 信息都要用）
    var opponentSummary = { total: allOpponents.length, shown: neighbours.length };
    for (const pair of neighbours) visibleIds.add(pair.a === selected ? pair.b : pair.a);
    edges = neighbours;
    // 补充邻居之间的连线，让网络更有结构
    const extra = [...stats.pairs.values()]
      .filter((p) => p.a !== selected && p.b !== selected && p.count >= Math.max(state.edgeThreshold, 2))
      .filter((p) => visibleIds.has(p.a) && visibleIds.has(p.b))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    edges = edges.concat(extra);
    const focusName = state.players.get(selected)?.name || "";
    const label = byId("networkModeLabel");
    if (seasonFocus) {
      const seasonText = state.year === "all" ? "全赛季" : `${state.year} 赛季`;
      label.textContent = `${focusName} · ${seasonText}交手网络 · 返回全局`;
      label.setAttribute("aria-label", `当前正在查看 ${focusName} 的${seasonText}交手网络，点击返回全局视图`);
      const totalOpponents = opponentSummary.total;
      const shownFocus = opponentSummary.shown;
      const note = byId("networkEdgeNote");
      if (note) note.textContent = totalOpponents > shownFocus
        ? `${seasonText}内共交手过 ${fmt(totalOpponents)} 位对手，图中显示交手次数最多的 ${fmt(shownFocus)} 位（不受下方阈值限制）；对手之间的连线仍只显示达到阈值的部分`
        : `${seasonText}内共交手过 ${fmt(totalOpponents)} 位对手，已全部显示（不受下方阈值限制）；对手之间的连线仍只显示达到阈值的部分`;
    } else {
      label.textContent = `${focusName} 的对手网络 · 返回全局`;
      label.setAttribute("aria-label", `当前正在查看 ${focusName} 的对手网络，点击返回全局视图`);
      const note = byId("networkEdgeNote");
      if (note) note.textContent = "只显示交手次数达到阈值的连线";
    }
    label.classList.add("is-focus");
  } else {
    ranked.slice(0, 34).forEach((p) => visibleIds.add(p.id));
    edges = [...stats.pairs.values()]
      .filter((p) => visibleIds.has(p.a) && visibleIds.has(p.b) && p.count >= state.edgeThreshold)
      .sort((a, b) => b.count - a.count)
      .slice(0, 110);
    const connected = new Set(edges.flatMap((p) => [p.a, p.b]));
    visibleIds = connected;
    const label = byId("networkModeLabel");
    label.textContent = "高频球员网络";
    label.classList.remove("is-focus");
    label.setAttribute("aria-label", "当前为全场高频球员网络");
    const note = byId("networkEdgeNote");
    if (note) note.textContent = "只显示交手次数达到阈值的连线";
  }

  const nodes = [...visibleIds].map((id) => stats.players.get(id)).filter(Boolean);
  byId("networkCount").textContent = `${nodes.length} 位球员 · ${edges.length} 条交手线`;
  byId("networkEmpty").hidden = nodes.length > 0;
  if (!nodes.length) {
    svg.replaceChildren();
    renderPlayerDetail(stats, "");
    return;
  }

  // 椭圆布局半径：rx/ry 由导出函数计算，渲染时用它给标签分配位置
  const W = 980, H = 500;
  const { pos: layout, rx, ry, cx, cy } = ellipseLayout(nodes, W, H);
  const neighbourIds = new Set(edges.filter((p) => p.a === selected || p.b === selected).flatMap((p) => [p.a, p.b]));

  svg.replaceChildren();
  svg.append(svgEl("ellipse", {
    class: "network-orbit", cx, cy, rx, ry, "aria-hidden": "true"
  }));
  const edgeGroup = svgEl("g");
  const maxCount = Math.max(...edges.map((p) => p.count), 1);
  for (const pair of edges) {
    const a = layout.get(pair.a), b = layout.get(pair.b);
    if (!a || !b) continue;
    const line = svgEl("line", {
      x1: a.x.toFixed(1), y1: a.y.toFixed(1), x2: b.x.toFixed(1), y2: b.y.toFixed(1),
      "stroke-width": String(Math.min(0.8 + Math.sqrt(pair.count) * 0.55, 4.5)),
      "stroke-opacity": String(0.16 + 0.5 * (pair.count / maxCount))
    });
    const g = svgEl("g", { class: "network-edge" });
    const title = svgEl("title");
    title.textContent = `${state.players.get(pair.a)?.name} × ${state.players.get(pair.b)?.name}：${pair.count} 场`;
    g.append(line, title);
    edgeGroup.append(g);
  }
  svg.append(edgeGroup);

  const nodeGroup = svgEl("g");
  for (const node of nodes) {
    const pt = layout.get(node.id);
    // 所有节点使用同一半径（不再按出场量缩放）；选中态仍只改变填充色与描边粗细
    const radius = NETWORK_NODE_RADIUS;
    // 该节点在椭圆上的参数角：用来求法线方向，标签朝椭圆外侧摆放
    const localAngle = Math.atan2((pt.y - cy) / (ry || 1), (pt.x - cx) / (rx || 1));
    const g = svgEl("g", {
      class: `network-node${node.id === selected ? " is-selected" : ""}${neighbourIds.has(node.id) && node.id !== selected ? " is-neighbour" : ""}`,
      tabindex: "0", role: "button", "data-player": node.id,
      "aria-label": `查看 ${node.name}`
    });
    const title = svgEl("title");
    title.textContent = `${node.name} · ${node.appearances} 场 · ${node.opponents.size} 个对手`;
    g.append(svgEl("circle", { cx: pt.x, cy: pt.y, r: radius }), title);
    // 标签沿椭圆法线方向朝外摆放，保证不同角度的节点标签不会叠在别的节点上
    const nx = Math.cos(localAngle);
    const ny = Math.sin(localAngle);
    const labelX = pt.x + nx * (radius + 4) + 2;
    const labelY = pt.y + ny * (radius + 4) + 4;
    const anchor = nx < -0.25 ? "end" : nx > 0.25 ? "start" : "middle";
    const label = svgEl("text", { x: labelX, y: labelY, "text-anchor": anchor });
    label.textContent = node.name.length > 14 ? `${node.name.slice(0, 13)}…` : node.name;
    g.append(label);
    // 网络图上不再放收藏星标：收藏统一放在右侧球员详情栏（点节点后出现“收藏”按钮）
    const choose = () => {
      state.selectedPlayer = state.selectedPlayer === node.id ? "" : node.id;
      // 在图上切换节点时回到常规的“对手网络”规则（阈值照常限制对手边）
      resetSeasonNetworkFocus();
      renderNetwork(matches);
    };
    g.addEventListener("click", choose);
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); } });
    nodeGroup.append(g);
  }
  svg.append(nodeGroup);
  renderPlayerDetail(stats, selected);
}

// 关系网络节点统一半径（viewBox 980×500 坐标）：节点大小一致，出场量改由悬停提示与右侧档案展示。
const NETWORK_NODE_RADIUS = 6.5;

// 按出场量排序后等角间隔排布，确保每个节点都落在椭圆轨道上。
function ellipseLayout(nodes, width, height) {
  const pos = new Map();
  if (!nodes.length) return { pos, rx: 0, ry: 0, cx: width / 2, cy: height / 2 };
  const cx = width / 2;
  const cy = height / 2;
  const rx = width * 0.39;
  const ry = height * 0.37;
  const ranked = [...nodes].sort((a, b) => b.appearances - a.appearances || a.name.localeCompare(b.name));
  ranked.forEach((node, index) => {
    const angle = -Math.PI / 2 + (Math.PI * 2 * index) / ranked.length;
    pos.set(node.id, {
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry
    });
  });
  return { pos, rx, ry, cx, cy };
}

function renderPlayerDetail(stats, selected) {
  const box = byId("playerDetail");
  if (!selected || !stats.players.has(selected)) {
    box.innerHTML = '<p class="placeholder">点击网络中的球员查看对手、胜率与最近交手。</p>';
    return;
  }
  const player = stats.players.get(selected);
  const rivals = [...stats.pairs.values()]
    .filter((p) => p.a === selected || p.b === selected)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((pair) => {
      const otherId = pair.a === selected ? pair.b : pair.a;
      const other = state.players.get(otherId);
      return `<button type="button" data-rival="${esc(otherId)}"><span>${esc(other?.name || "?")}</span><small>${pair.count} 场 ↗</small></button>`;
    }).join("");
  const recent = state.matches
    .filter((m) => (m.w === selected || m.l === selected) &&
      (state.year === "all" || m.year === state.year) &&
      (state.surface === "all" || m.surface === state.surface) &&
      matchInLevelGroup(m, state.level))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 6)
    .map((m) => {
      const won = m.w === selected;
      const other = won ? m.ln : m.wn;
      return `<li><span>${m.date.slice(0, 4)}-${m.date.slice(4, 6)}</span><span>${won ? "胜" : "负"} ${esc(other)} · ${esc(m.name)}（${esc(m.round)}）</span>${matchFavHtml(m)}</li>`;
    }).join("");
  const winRate = player.appearances ? Math.round((player.wins / player.appearances) * 100) : 0;
  const profile = state.profiles.get(selected) || {};
  const born = profile.born ? `${profile.born.slice(0, 4)} 年生` : "";
  const hand = profile.hand === "L" ? "左手持拍" : profile.hand === "R" ? "右手持拍" : "";
  const height = profile.height ? `${profile.height} cm` : "";
  const bio = [born, hand, height].filter(Boolean).join(" · ");
  const titleLine = profile.titles !== undefined
    ? `<p class="player-bio">档案赛事冠军 <b>${fmt(profile.titles)}</b> 个 · 亚军 ${fmt(profile.finals || 0)} 个 <span>（仅统计本站已定位级别的决赛）</span></p>`
    : "";
  const photo = playerPhotoUrl(player.name);
  box.innerHTML = `<div class="player-head">${photo ? `<img class="player-photo" src="${escAttr(photo)}" alt="${escAttr(player.name)}" loading="lazy">` : ""}<h3 class="player-name">${esc(player.name)}</h3>${favBtnHtml("player", player.id, playerFavPayload(player.id, player.name, player.ioc || profile.ioc || ""))}</div>
    <p class="player-meta">${esc(player.ioc || "国家/地区未知")} · ID ${esc(player.id)}</p>
    ${bio ? `<p class="player-bio">${esc(bio)}</p>` : ""}
    ${titleLine}
    <div class="player-stats">
      <div><strong>${fmt(player.appearances)}</strong><span>出场</span></div>
      <div><strong>${fmt(player.opponents.size)}</strong><span>不同对手</span></div>
      <div><strong>${winRate}%</strong><span>样本胜率</span></div>
    </div>
    <p class="rival-list-title">交手最多的对手 <small>点击查看该球员的网络</small></p>
    <div class="rival-list">${rivals || '<span class="placeholder">当前筛选下暂无对手记录。</span>'}</div>
    <p class="rival-list-title">最近赛果 <small>点击 ☆ 收藏比赛</small></p>
    <ul class="recent-list">${recent || "<li><span>—</span><span>当前筛选下暂无赛果</span></li>"}</ul>`;
  box.querySelectorAll("[data-rival]").forEach((button) => {
    button.addEventListener("click", () => {
      const rivalId = button.dataset.rival;
      state.selectedPlayer = rivalId;
      resetSeasonNetworkFocus();
      if (PT() && PT().recordRivalry) PT().recordRivalry(selected, rivalId);
      renderNetwork(filteredMatches());
    });
  });
  box.querySelectorAll("[data-fav]").forEach((btn) => {
    // 点击后由平台模块统一切换收藏并刷新；这里负责重绘面板
    btn.addEventListener("click", () => setTimeout(() => renderPlayerDetail(stats, state.selectedPlayer), 0));
  });
}

/* ------------------------------ 图例 / 文案 ------------------------------ */
function renderLegends() {
  byId("heroLegend").innerHTML = MAP_GROUPS.slice(0, 3).map((g) =>
    `<span><i style="background:${g.color}"></i>${g.label}</span>`).join("");
  byId("mapLegend").innerHTML = MAP_GROUPS.map((g) =>
    `<span data-group="${g.key}" data-on="${state.mapGroups.has(g.key)}"><i style="background:${g.color}"></i>${g.label}</span>`).join("");
}

function updateTourLabels() {
  const tour = state.tour.toUpperCase();
  const networkTour = byId("networkTourLabel");
  if (networkTour) networkTour.textContent = `${tour} · 单打交手`;
  document.querySelectorAll("[data-tour-choice]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.tourChoice === state.tour));
  });
  const search = byId("networkSearch");
  if (search) search.placeholder = state.tour === "wta" ? "搜索球员，如 Swiatek" : "搜索球员，如 Djokovic";
  const heroMeta = byId("heroMeta");
  const mf = state.manifest?.tours?.[state.tour];
  if (heroMeta && mf) {
    const end = mf.coverage_end;
    heroMeta.innerHTML = `<span>${tour} 单打</span><i></i><span>${fmt(state.matches.length)} 场有效赛果</span><i></i><span>数据止于 ${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}</span>`;
  }
}

function renderMethodCoverage() {
  const mf = state.manifest?.tours?.[state.tour];
  const el = byId("methodCoverage");
  if (!el || !mf) return;
  const end = mf.coverage_end;
  const total = mf.matches_by_level ? Object.values(mf.matches_by_level).reduce((sum, value) => sum + Number(value || 0), 0) : 0;
  const missingMonths = mf.last_year_months_missing || [];
  el.textContent = `${mf.tour.toUpperCase()} 本地赛果覆盖 ${mf.coverage_start.slice(0, 4)}-${mf.coverage_start.slice(4, 6)}-${mf.coverage_start.slice(6, 8)} 至 ${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}；按赛事级别汇总 ${fmt(total)} 场，排除 ${fmt(mf.walkovers_excluded || 0)} 条 W/O，保留 ${fmt(mf.retired_included || 0)} 条退赛记录。` +
    (missingMonths.length ? `${end.slice(0, 4)} 年仅覆盖 ${mf.last_year_months_present?.join("、") || "部分月份"} 月；缺少 ${missingMonths.join("、")}，故末年不是完整赛季，不宜与完整年份直接比较。` : "");
}

/* ------------------------------ 渲染总控 ------------------------------ */
function renderAll() {
  if (state.loading) return;
  const matches = filteredMatches();
  const stats = buildStats(matches);
  renderStats(matches, stats);
  renderTimeline(matches);
  renderLevelBars(matches);
  renderInsight(stats);
  renderMap();
  renderCityDetail();
  renderNetwork(matches);
  renderMethodCoverage();
  updateTourLabels();
}

function bindFilters() {
  const setSeason = (e) => {
    state.year = e.target.value;
    byId("seasonFilter").value = state.year;
    byId("networkSeasonFilter").value = state.year;
    renderAll();
  };
  byId("seasonFilter").addEventListener("change", setSeason);
  byId("networkSeasonFilter").addEventListener("change", setSeason);
  byId("levelFilter").addEventListener("change", (e) => { state.level = e.target.value; renderAll(); });
  byId("surfaceFilter").addEventListener("change", (e) => { state.surface = e.target.value; renderAll(); });
  byId("networkSearch").addEventListener("input", (e) => { state.search = e.target.value; resetSeasonNetworkFocus(); renderNetwork(filteredMatches()); });
  byId("clearSearch").addEventListener("click", () => {
    byId("networkSearch").value = "";
    state.search = "";
    state.selectedPlayer = "";
    resetSeasonNetworkFocus();
    renderNetwork(filteredMatches());
  });
  byId("edgeThreshold").addEventListener("input", (e) => {
    state.edgeThreshold = Number(e.target.value);
    byId("edgeThresholdValue").textContent = String(state.edgeThreshold);
    renderNetwork(filteredMatches());
  });
  // 进入某球员的对手网络后，标题变成“返回全局”，点它即可退出自我中心视图
  byId("networkModeLabel").addEventListener("click", () => {
    if (!state.selectedPlayer && !state.search) return;
    state.search = "";
    state.selectedPlayer = "";
    resetSeasonNetworkFocus();
    byId("networkSearch").value = "";
    renderNetwork(filteredMatches());
  });
}

/** 退出“全赛季交手网络”模式（恢复阈值对对手边的限制）。 */
function resetSeasonNetworkFocus() {
  state.focusEdgeThreshold = null;
  state.focusPlayer = "";
}

/* ------------------------------ 首页轮播 ------------------------------ */
function initHero() {
  const slides = [...document.querySelectorAll("[data-hero-slide]")];
  const dots = [...document.querySelectorAll("[data-hero-index]")];
  const pause = byId("heroPause");
  let index = 0;
  let timer = null;
  let paused = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const show = (i) => {
    index = (i + slides.length) % slides.length;
    slides.forEach((s, si) => s.classList.toggle("is-active", si === index));
    dots.forEach((d, di) => di === index ? d.setAttribute("aria-current", "true") : d.removeAttribute("aria-current"));
  };
  const start = () => { if (!paused && !timer) timer = setInterval(() => show(index + 1), 6500); };
  const stop = () => { clearInterval(timer); timer = null; };
  dots.forEach((d) => d.addEventListener("click", () => show(Number(d.dataset.heroIndex))));
  pause.setAttribute("aria-pressed", String(paused));
  pause.textContent = paused ? "继续" : "暂停";
  pause.addEventListener("click", () => {
    paused = !paused;
    pause.setAttribute("aria-pressed", String(paused));
    pause.textContent = paused ? "继续" : "暂停";
    if (paused) stop(); else start();
  });
  show(0);
  start();
}

/* ------------------------------ 启动 ------------------------------ */
function init() {
  document.querySelectorAll("[data-tour-choice]").forEach((button) => {
    button.addEventListener("click", () => window.setSiteTour(button.dataset.tourChoice));
  });
  // Keep the active year / level / surface when comparing ATP and WTA.
  window.siteTourChanged = (tour) => activateTour(tour, { resetState: false });
  window.sitePageChanged = (page) => {
    if (page === "map" && state.pendingEvent) {
      const id = state.pendingEvent; state.pendingEvent = "";
      openEventInMap(id);
    }
  };
  renderLegends();
  bindFilters();
  initMap();
  initHero();
  setupPlatformBridge();
  loadPlayerPhotos();
  activateTour(state.tour);
}

/* 把站内数据与个性化平台连接：供 My Tennis 跳转详情、Quiz 生成题目 */
function setupPlatformBridge() {
  const api = PT();
  if (!api) return;
  api.getTours = () => {
    // 球员照片表（归一化姓名 → images/players/...）：供「我的收藏」里的球员卡使用
    const photos = {};
    for (const [key, url] of playerPhotoIndex) photos[key] = String(url).replace(/^\.?\//, "");
    const toursData = (t) => cache.get(`${t}-data`) || { matches: [], events: [], players: [] };
    return {
      atp: { matches: toursData("atp").matches, events: toursData("atp").events, players: toursData("atp").players },
      wta: { matches: toursData("wta").matches, events: toursData("wta").events, players: toursData("wta").players },
      photos,
      // 单打签表清单（event id → 文件 / 签位数 / 场数 …）：供「我的巡回赛」卡片下的近两届签表缩略图使用
      draws: state.draws || {}
    };
  };
  // 签表查看器（全站唯一）：My Tennis 的签表缩略图也通过它打开大图
  api.openDraw = (eventId) => { openDrawViewer(eventId); };
  // 打开某球员的个人交手网络；options.year（"all" 或 "2026" 这类赛季）用于「全赛季交手网络」。
  api.openPlayer = (tour, playerId, options = {}) => {
    const switching = tour !== state.tour;
    const yearChanged = applyNetworkYear(options.year);
    if (switching) window.setSiteTour(tour);
    state.search = "";
    if (byId("networkSearch")) byId("networkSearch").value = "";
    // 全赛季交手网络：该球员的全部对手都显示（对手边不受连线阈值限制）
    if (options.seasonNetwork || state.focusEdgeThreshold !== null) {
      state.focusEdgeThreshold = 1;
      state.focusPlayer = playerId;
    }
    // 用户点“返回全局”后 state.selectedPlayer 已被清空，但进入本页时仍应直接聚焦该球员，因此总是记为待选中的球员
    state.pendingDetail = { ...(state.pendingDetail || {}), player: playerId };
    if (!switching && !yearChanged) state.selectedPlayer = playerId;
    window.navigateSitePage("network");
    // 跳转后若数据早已就绪、pendingDetail 不会再被消费，这里立即消费并重绘
    if (!state.loading) { applyPendingNetworkDetail(); renderNetwork(filteredMatches()); }
  };
  api.openMatch = (tour, matchId, options = {}) => {
    const switching = tour !== state.tour;
    const yearChanged = applyNetworkYear(options.year);
    if (switching) window.setSiteTour(tour);
    const m = state.matches.find((x) => matchFavId(x) === matchId);
    if (m) {
      state.search = "";
      state.focusEdgeThreshold = null;
      state.focusPlayer = "";
      state.pendingDetail = { ...(state.pendingDetail || {}), player: m.w };
      if (!switching && !yearChanged) state.selectedPlayer = m.w;
    }
    window.navigateSitePage("network");
    if (!state.loading) { applyPendingNetworkDetail(); renderNetwork(filteredMatches()); }
  };
  api.openEvent = (tour, eventId) => {
    // 赛事 ID 自带巡回赛前缀（atp:/wta:），与目录一致
    const wanted = eventId.startsWith("atp:") ? "atp" : eventId.startsWith("wta:") ? "wta" : tour;
    const switching = wanted !== state.tour;
    if (switching) window.setSiteTour(wanted);
    window.navigateSitePage("map");
    if (state.loading) state.pendingDetail = { event: eventId };
    else openEventInMap(eventId);
  };
}

/**
 * 消费待选中的球员/城市/赛事（跨巡回赛跳转时由 activateTour 调用；同巡回赛跳转时这里立即消费，
 * 否则 pending 会滞留到之后的某次巡回赛切换时被误用）。
 */
function applyPendingNetworkDetail() {
  const pending = state.pendingDetail;
  state.pendingDetail = null;
  if (!pending) return;
  if (pending.player) state.selectedPlayer = pending.player;
  if (pending.city && state.cities.has(pending.city)) openCityInMap(pending.city);
  if (pending.event) {
    const event = state.events.get(pending.event);
    if (event) {
      openCityInMap(cityKey(event.city, event.country));
      // 与 openEventInMap 一致：250 级赛事自动打开地图开关
      if (groupOf(event.level) === "250" && !state.mapGroups.has("250")) {
        state.mapGroups.add("250");
        const showMinor = byId("showMinor");
        if (showMinor) showMinor.checked = true;
      }
    }
    state.selectedEventId = pending.event;
  }
}

/** 切换赛季并同步全站筛选控件；返回是否发生了变化。 */
function applyNetworkYear(year) {
  const next = String(year || "all");
  const valid = next === "all" || [...(byId("seasonFilter")?.options || [])].some((opt) => opt.value === next);
  const target = valid ? next : "all";
  const changed = state.year !== target;
  state.year = target;
  const season = byId("seasonFilter");
  if (season) season.value = target;
  const networkSeason = byId("networkSeasonFilter");
  if (networkSeason) networkSeason.value = target;
  return changed;
}

/** 选中城市并把视图移过去（详情跳转与刷新恢复共用）。使用与目录一致的 cityKey。 */
function openCityInMap(key) {
  const city = state.cities.get(key);
  if (!city) return false;
  state.selectedCity = key;
  state.focusedCity = key;
  if (PT() && PT().recordExploreCity) PT().recordExploreCity(key);
  const [x, y] = project(city.lon, city.lat);
  state.mapZoom = Math.max(state.mapZoom, 3.4);
  state.mapCenter = { x, y };
  return true;
}

document.addEventListener("DOMContentLoaded", init);
