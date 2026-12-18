// 无浏览器环境下的静态自检：用最小 DOM 桩在 Node 里真正执行 app.js 的渲染路径。
// 覆盖：数据解析、统计、时间线、级别分布、网络图构建、城市面板、WTA 切换。
// 用法：node scripts/selfcheck.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const errors = [];
const results = [];

/* ---------------- 最小 DOM 桩 ---------------- */
class Node {
  constructor(tag = "div") {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this._text = "";
    this._html = "";
    this.hidden = false;
    this.value = "";
    this.checked = false;
    this.classList = {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      toggle(c, force) { const on = force === undefined ? !this._set.has(c) : force; if (on) this._set.add(c); else this._set.delete(c); return on; },
      contains(c) { return this._set.has(c); }
    };
  }
  set className(v) { this._set = v; }
  get className() { return [...this.classList._set].join(" "); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text || this.children.map((c) => c.textContent).join(""); }
  set innerHTML(v) { this._html = String(v); this.children = []; }
  get innerHTML() { return this._html || this.children.map((c) => c._html || c.textContent).join(""); }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === "class") { this.className = v; this.classList._set = new Set(String(v).split(/\s+/).filter(Boolean)); }
    if (k.startsWith("data-")) this.dataset[toDataKey(k)] = String(v);
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
  replaceChildren(...nodes) { this.children = []; this._html = ""; nodes.forEach((n) => this.appendChild(n)); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener() {}
  dispatch(type, event = {}) { (this.listeners[type] || []).forEach((fn) => fn({ preventDefault() {}, ...event })); }
  focus() {}
  setPointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 500 }; }
  querySelector(sel) { return collectMatches(this, sel)[0] || null; }
  querySelectorAll(sel) { return collectMatches(this, sel); }
  closest(sel) {
    let node = this;
    while (node) {
      if (matchesSelector(node, sel)) return node;
      node = node.parentNode;
    }
    return null;
  }
  contains() { return false; }
  scrollIntoView() {}
  get clientWidth() { return 1000; }
}

function toDataKey(attr) { return attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()); }

// 极简选择器：支持 .class、#id、[attr]、[attr="v"]、tag、多段并列
function matchesSelector(node, sel) {
  if (!node || !node.attributes && !node.classList) return false;
  const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
  return parts.some((part) => matchCompound(node, part));
}
function matchCompound(node, sel) {
  const tokens = sel.match(/(\.[\w-]+|#[-\w]+|\[[^\]]+\]|[a-zA-Z][\w-]*)/g) || [];
  if (!tokens.length) return false;
  for (const t of tokens) {
    if (t.startsWith(".")) {
      if (!(node.classList && node.classList.contains(t.slice(1)))) return false;
    } else if (t.startsWith("#")) {
      if ((node.attributes.id ?? node.id) !== t.slice(1)) return false;
    } else if (t.startsWith("[")) {
      const m = t.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
      if (!m) return false;
      const [, attr, value] = m;
      const data = attr.startsWith("data-") ? (node.dataset || {})[toDataKey(attr)] : undefined;
      const actual = data !== undefined ? data : node.attributes[attr];
      if (value === undefined) { if (actual === undefined || actual === null) return false; }
      else if (String(actual) !== value) return false;
    } else if (String(node.tagName).toLowerCase() !== t.toLowerCase()) return false;
  }
  return true;
}

function walk(node, fn) {
  for (const child of node.children || []) { fn(child); walk(child, fn); }
}

function collectMatches(root, selector) {
  const out = [];
  walk(root, (node) => {
    if (matchesSelector(node, selector)) out.push(node);
  });
  return out;
}

const ids = new Map();
const doc = {
  documentElement: new Node("html"),
  body: new Node("body"),
  getElementById(id) {
    if (!ids.has(id)) { const n = new Node("div"); n.attributes.id = id; ids.set(id, n); }
    return ids.get(id);
  },
  createElementNS(ns, tag) { return new Node(tag); },
  createElement(tag) { return new Node(tag); },
  querySelectorAll(sel) {
    const out = [];
    for (const node of ids.values()) out.push(...collectMatches(node, sel));
    return out;
  },
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  addEventListener() {}
};
const modes = ["top", "ego"];

// 内存 LocalStorage，模拟刷新后保留个人数据
const store = new Map();
const localStorageStub = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
};

function stubFetch(url) {
  const file = path.join(ROOT, url.replace(/^\.\//, ""));
  return new Promise((resolve) => {
    if (!fs.existsSync(file)) return resolve({ ok: false, status: 404, json: async () => null });    const text = fs.readFileSync(file, "utf8");
    resolve({ ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text.replace(/^\uFEFF/, "")) });
  });
}

function evaluate(assertion, label) {
  try {
    const ok = assertion();
    results.push({ label, ok: Boolean(ok) });
    if (!ok) errors.push(`断言失败：${label}`);
  } catch (err) {
    results.push({ label, ok: false });
    errors.push(`${label} 抛出异常：${err.message}`);
  }
}

const windowStub = {
  matchMedia: () => ({ matches: false }),
  addEventListener() {},
  scrollTo() {},
  localStorage: localStorageStub,
  location: { search: "" },
  history: { pushState() {} },
  confirm: () => true,
  document: doc
};
const sandbox = {
  console,
  document: doc,
  window: windowStub,
  localStorage: localStorageStub,
  navigator: { language: "zh-CN", userAgent: "selfcheck" },
  fetch: stubFetch,
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, Intl, URLSearchParams, Math, JSON, Promise,
  Number, String, Object, Array, Map, Set, Error, Date, Boolean, RegExp, Blob: class Blob { constructor(parts) { this.parts = parts; } }
};
sandbox.globalThis = sandbox;
windowStub.window = windowStub;
vm.createContext(sandbox);

// 先跑个性化平台模块（它需要在 DOM 就绪后初始化；自检里手动调用 init）
const platformCode = fs.readFileSync(path.join(ROOT, "tennis-platform.js"), "utf8");
vm.runInContext(platformCode, sandbox, { filename: "tennis-platform.js" });

const code = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
// 把脚本内的顶层 const 提升为全局，便于自检读取状态
const patched = code.replace(/^const (state|LEVELS|cache) =/gm, "var $1 =")
  .replace(/^const byId =/gm, "var byId =")
  .replace(/^function (filteredEvents|selectCity|activateTour|filteredMatches|buildStats|ellipseLayout|setupPlatformBridge|openEventInMap)\b/gm, "globalThis.$1 = function $1");
vm.runInContext(patched, sandbox, { filename: "app.js" });
vm.runInContext("init()", sandbox);
// 平台模块在自检环境里需要注入 DOM 根；init() 是异步的（lazy 加载目录），手动触发一次
windowStub.Platform._setRoot(doc);
windowStub.__ptInit();

setTimeout(async () => {
  const state = sandbox.state;
  evaluate(() => state.matches.length > 78000, `ATP 赛果读入（${state.matches.length}）`);
  evaluate(() => state.events.size > 3000, `赛事索引（${state.events.size}）`);
  evaluate(() => state.cities.size > 20, `城市索引（${state.cities.size}）`);
  evaluate(() => doc.getElementById("statMatches").textContent === "41,682", `默认地图级别统计 = 41,682（实际 ${doc.getElementById("statMatches").textContent}）`);
  evaluate(() => /场/.test(doc.getElementById("filterCaption").textContent), "筛选摘要已渲染");
  evaluate(() => doc.getElementById("seasonChart").innerHTML.includes("timeline-item"), "时间线柱形已渲染");
  evaluate(() => doc.getElementById("levelBars").innerHTML.includes("level-bar"), "级别分布条已渲染");
  evaluate(() => doc.getElementById("mapStatus").textContent.includes("个赛事落点"), `地图状态（${doc.getElementById("mapStatus").textContent}）`);
  evaluate(() => doc.getElementById("worldMap").children.length > 100, `地图图元数量（${doc.getElementById("worldMap").children.length}）`);
  evaluate(() => doc.getElementById("unlocatedCount").textContent.includes("个"), "未定位列表已渲染");
  evaluate(() => doc.getElementById("networkGraph").children.length >= 2, `网络图层数（${doc.getElementById("networkGraph").children.length}）`);
  evaluate(() => doc.getElementById("networkCount").textContent.includes("位球员"), `网络计数（${doc.getElementById("networkCount").textContent}）`);
  const ellipseNodes = Array.from({ length: 12 }, (_, i) => ({ id: String(i), name: `Player ${i}`, appearances: 12 - i }));
  const ellipse = sandbox.ellipseLayout(ellipseNodes, 980, 500);
  const ellipseRadii = [...ellipse.pos.values()].map((point) =>
    ((point.x - ellipse.cx) / ellipse.rx) ** 2 + ((point.y - ellipse.cy) / ellipse.ry) ** 2
  );
  evaluate(() => ellipseRadii.every((radius) => Math.abs(radius - 1) < 1e-9), "所有网络节点都位于椭圆轨道上");
  evaluate(() => new Set([...ellipse.pos.values()].map((point) => `${point.x.toFixed(5)},${point.y.toFixed(5)}`)).size === ellipseNodes.length, "椭圆上的节点位置互不重合");
  evaluate(() => sandbox.filteredEvents().every((e) => e.lat !== null), "地图上所有城市都有坐标");
  evaluate(() => [...state.events.values()].some((e) => e.name === "Adelaide" && e.city === "Adelaide" && e.lat !== null), "ATP 250 城市地点已补齐");
  doc.getElementById("showMinor").dispatch("change", { target: { checked: true } });
  evaluate(() => sandbox.filteredEvents().some((e) => e.level === "m250"), "开启 250 显示后地图筛选包含 ATP 250");
  let hasGrayMinorMarker = false;
  walk(doc.getElementById("worldMap"), (marker) => {
    if (!(marker.attributes.class || "").startsWith("city-marker")) return;
    walk(marker, (child) => {
      if (child.attributes.class === "marker-dot" && child.attributes.fill === "#9a9a8c") hasGrayMinorMarker = true;
    });
  });
  evaluate(() => hasGrayMinorMarker, "ATP 250 独立城市以灰点绘制");
  doc.getElementById("showMinor").dispatch("change", { target: { checked: false } });
  evaluate(() => {
    const atp = [...state.events.values()];
    return atp.some((e) => e.name === "Canada Masters" && e.year === 2023 && e.city === "Toronto") &&
      atp.some((e) => e.name === "Canada Masters" && e.year === 2024 && e.city === "Montreal");
  }, "ATP 加拿大大师赛按赛季区分轮换城市");

  // 交互：选择赛季 + 切到 WTA
  doc.getElementById("seasonFilter").dispatch("change", { target: { value: "2025" } });
  evaluate(() => doc.getElementById("filterCaption").textContent.includes("2025 赛季"), "赛季筛选生效");
  evaluate(() => doc.getElementById("networkSeasonFilter").value === "2025", "数据页赛季同步到关系网络筛选");
  doc.getElementById("networkSeasonFilter").dispatch("change", { target: { value: "2024" } });
  evaluate(() => state.year === "2024" && doc.getElementById("seasonFilter").value === "2024", "关系网络赛季筛选同步全站");
  doc.getElementById("seasonFilter").dispatch("change", { target: { value: "all" } });
  doc.getElementById("levelFilter").dispatch("change", { target: { value: "all" } });
  evaluate(() => doc.getElementById("statMatches").textContent === "78,882", `全部级别统计 = 78,882（实际 ${doc.getElementById("statMatches").textContent}）`);
  doc.getElementById("levelFilter").dispatch("change", { target: { value: "map" } });

  await sandbox.activateTour("wta");
  evaluate(() => state.tour === "wta" && state.matches.length > 70000, `WTA 切换后赛果（${state.matches.length}）`);
  evaluate(() => doc.getElementById("mapStatus").textContent.startsWith("WTA"), "WTA 地图状态更新");
  evaluate(() => sandbox.filteredEvents().length > 100, `WTA 已定位赛事（${sandbox.filteredEvents().length}）`);
  evaluate(() => ["Granby", "Quebec City", "Bucharest"].every((name) =>
    [...state.events.values()].some((e) => e.name === name && e.city && e.lat !== null)
  ), "WTA 250 城市地点已补齐");
  evaluate(() => {
    const wta = [...state.events.values()];
    return wta.some((e) => e.name === "Toronto" && e.year === 2024 && e.city === "Toronto" && e.level === "w1000") &&
      wta.some((e) => e.name === "Montreal" && e.year === 2023 && e.city === "Montreal" && e.level === "w1000");
  }, "WTA 加拿大公开赛城市和级别正确");
  evaluate(() => [...state.events.values()].some((e) => e.name === "Toronto" && e.year === 2001 && e.city === "Toronto" && e.level === "legacy"), "WTA 旧分级不会被地点目录改写");
  doc.getElementById("citySearch").value = "Granby";
  doc.getElementById("citySearchButton").dispatch("click");
  evaluate(() => doc.getElementById("cityDetail").innerHTML.includes("city-heading") &&
    doc.getElementById("cityDetail").innerHTML.includes("Granby"), "搜索定位后显示城市详情");

  // 赛果里的城市字段来自原始名（带大小写与空格），前端索引用的是归一化 key（melbourne|australia）。
  // 真实交互里 key 来自 catalogue，因此这里检查这条归一化约定是否成立。
  const cityKeyOf = (e) => [...sandbox.state.cities.values()].find((c) => c.city.toLowerCase() === String(e.city).toLowerCase() && c.country === e.country)?.key || "";
  const city = sandbox.filteredEvents().find((e) => cityKeyOf(e));
  vm.runInContext(`selectCity(${JSON.stringify(cityKeyOf(city))})`, sandbox);
  evaluate(() => doc.getElementById("cityDetail").innerHTML.includes("city-heading") &&
    doc.getElementById("cityDetail").innerHTML.includes("city-event"), `城市面板渲染赛事卡（${city.name} / ${city.city}）`);
  doc.getElementById("citySearch").value = "Toronto";
  doc.getElementById("citySearchButton").dispatch("click");
  evaluate(() => doc.getElementById("cityDetail").innerHTML.includes("city-event"), "城市搜索后显示赛事卡");
  // 球员档案：选中一位球员后应读出球员表字段
  evaluate(() => state.profiles.size > 2000, `球员档案载入（${state.profiles.size}）`);
  const star = [...state.players.values()].find((p) => p.name === "Novak Djokovic") || [...state.players.values()][0];
  state.selectedPlayer = star.id;
  vm.runInContext(`renderNetwork(filteredMatches())`, sandbox);
  const ph = doc.getElementById("playerDetail").innerHTML;
  evaluate(() => ph.includes(star.name) && /年生|持拍/.test(ph), `球员档案展开（${star.name}）`);
  // 低级别城市：应给出“被级别开关隐藏”的说明而不是空白
  const minorCity = [...sandbox.state.events.values()].find((e) => e.level === "m250" && e.lat !== null);
  if (minorCity) {
    vm.runInContext(`selectCity(${JSON.stringify(cityKeyOf(minorCity))})`, sandbox);
    const html = doc.getElementById("cityDetail").innerHTML;
    evaluate(() => html.includes("级别开关") || html.includes("city-event"), `低级别城市面板有解释（${minorCity.name}）`);
  }

  /* ================= 个性化平台自检 ================= */
  const P = windowStub.Platform;
  const flush = () => new Promise((r) => setTimeout(r, 30));
  // 把真实的 data/collectibles.json 注入平台目录（自检不依赖浏览器 fetch）
  try {
    const collectibles = JSON.parse(fs.readFileSync(path.join(ROOT, "data/collectibles.json"), "utf8"));
    P._setCatalog(collectibles.cards, collectibles.quiz);
  } catch (error) { /* 没有目录时退回内置卡片 */ }
  // 切回 ATP 便于用固定数据做断言
  await sandbox.activateTour("atp");
  await flush();

  // 1. 收藏：球员 / 比赛 / 赛事 / 赛事系列
  const djokovic = [...state.players.values()].find((p) => p.name === "Novak Djokovic");
  evaluate(() => djokovic && !P.isFav("player", djokovic.id), "初始状态：Djokovic 未被收藏");
  P.toggleFav("player", djokovic.id, { name: djokovic.name, ioc: djokovic.ioc });
  evaluate(() => P.isFav("player", djokovic.id), "收藏球员后 isFav 为真");
  evaluate(() => JSON.parse(store.get("courtAndConnections.v1")).favs.players.some((x) => x.id === djokovic.id), "球员收藏写入 LocalStorage（只存 ID 与少量展示字段）");
  const sampleMatch = state.matches.find((m) => m.w === djokovic.id && m.level === "slam");
  const mId = P.matchKeyOf(sampleMatch);
  P.toggleFav("match", mId, {});
  evaluate(() => P.isFav("match", mId), "收藏比赛后 isFav 为真");
  const slamEvent = [...state.events.values()].find((e) => e.slam && e.year === 2024 && e.champion);
  P.toggleFav("event", slamEvent.id, { name: slamEvent.name, year: slamEvent.year, tour: "atp" });
  evaluate(() => P.isFav("event", slamEvent.id), "收藏赛事后 isFav 为真");
  P.toggleFav("tournament", "atp:Wimbledon", { name: "Wimbledon", tag: "Wimbledon", tour: "atp" });
  evaluate(() => P.isFav("tournament", "atp:Wimbledon"), "收藏赛事系列后 isFav 为真");
  evaluate(() => {
    const d = JSON.parse(store.get("courtAndConnections.v1"));
    return d.favs.events.every((x) => !("champion" in x) && !("matches" in x)) && d.favs.matches.every((x) => !("wn" in x));
  }, "收藏只保存 ID（不重复存储赛果本体）");

  // 2. 取消收藏
  P.toggleFav("player", djokovic.id, { name: djokovic.name });
  evaluate(() => !P.isFav("player", djokovic.id), "再次点击取消收藏球员");
  P.toggleFav("player", djokovic.id, { name: djokovic.name, ioc: djokovic.ioc });

  // 3. 收藏按钮渲染：网络节点星标、球员档案、赛果、城市面板、未定位列表
  state.selectedPlayer = djokovic.id;
  vm.runInContext("renderNetwork(filteredMatches())", sandbox);
  const graphEl = doc.getElementById("networkGraph");
  const nodeStars = graphEl.querySelectorAll(".network-star");
  evaluate(() => nodeStars.length > 0, `网络节点渲染收藏星标（${nodeStars.length}）`);
  evaluate(() => nodeStars.some((g) => g.classList.contains("is-active")), "已收藏球员的节点星标为激活态");
  evaluate(() => doc.getElementById("playerDetail").innerHTML.includes('data-fav="player"'), "球员档案含收藏按钮");
  evaluate(() => doc.getElementById("playerDetail").innerHTML.includes('data-fav="match"'), "球员档案最近赛果含比赛收藏按钮");
  const cityWithEvents = [...state.cities.values()].find((c) => [...state.events.values()].filter((e) => e.city === c.city && e.level === "slam").length > 0);
  vm.runInContext(`selectCity(${JSON.stringify(cityWithEvents.key)})`, sandbox);
  evaluate(() => !doc.getElementById("cityDetail").innerHTML.includes('data-fav="event"'), "城市面板具体赛事不显示收藏按钮");
  // 赛事系列收藏：同城多个赛事系列时出现（如 Melbourne 有 Australian Open）
  const multiSeriesCity = [...state.cities.values()].find((c) => {
    const evs = [...state.events.values()].filter((e) => e.city === c.city && e.country === c.country && ["slam", "m1000", "m500"].includes(e.level));
    return new Set(evs.map((e) => e.catalogue).filter(Boolean)).size > 1;
  });
  if (multiSeriesCity) {
    vm.runInContext(`selectCity(${JSON.stringify(multiSeriesCity.key)})`, sandbox);
    evaluate(() => doc.getElementById("cityDetail").innerHTML.includes('data-fav="tournament"'), `城市面板含赛事系列收藏（${multiSeriesCity.city}）`);
    vm.runInContext(`selectCity(${JSON.stringify(cityWithEvents.key)})`, sandbox);
  } else {
    evaluate(() => true, "（当前筛选下没有多系列城市，跳过赛事系列收藏断言）");
  }
  // 未定位列表：默认地图级别筛选下没有未定位赛事；放宽到全部级别后再验证
  const prevLevel = state.level; const prevYearForUnlocated = state.year;
  state.level = "all"; state.year = "all"; state.surface = "all";
  vm.runInContext("renderAll()", sandbox);
  evaluate(() => doc.getElementById("unlocatedList").innerHTML.includes('data-fav="event"') || doc.getElementById("unlocatedCount").textContent.includes("0 个"), "未定位赛事列表含收藏按钮（放宽筛选后）");
  state.level = prevLevel; state.year = prevYearForUnlocated; state.surface = "all";
  vm.runInContext("renderAll()", sandbox);
  evaluate(() => P.isFav("event", slamEvent.id), "收藏赛事在渲染后仍保持收藏状态");

  // 4. 探索计数：城市与交手关系
  const cityKeyForExplore = cityWithEvents.key;
  vm.runInContext(`selectCity(${JSON.stringify(cityKeyForExplore)})`, sandbox);
  evaluate(() => P._data().explore.cities.includes(cityKeyForExplore), "选择城市记入已探索城市");
  const rivalPlayer = [...state.players.values()].find((p) => p.name === "Rafael Nadal");
  P.recordRivalry(djokovic.id, rivalPlayer.id);
  P.recordRivalry(rivalPlayer.id, djokovic.id);
  evaluate(() => P._data().explore.rivalries.length === 1, "同一组交手关系只计一次");
  evaluate(() => P._data().explore.rivalries[0] === [djokovic.id, rivalPlayer.id].sort().join("|"), "交手关系按双方 ID 排序去重");

  // 5. 每日 Quiz：固定题目、答题计分、每日限制、刷新保留
  const q1 = P._buildQuiz("2026-12-17", "atp");
  const q2 = P._buildQuiz("2026-12-17", "atp");
  const q3 = P._buildQuiz("2026-12-18", "atp");
  evaluate(() => Array.isArray(q1) && q1.length === 5, `每日题目为 5 道（${q1 && q1.length}）`);
  evaluate(() => JSON.stringify(q1) === JSON.stringify(q2), "同一日期重复生成题目完全一致");
  evaluate(() => JSON.stringify(q1) !== JSON.stringify(q3) || q1.some((q, i) => q.question !== q3[i].question), "不同日期题目不同");
  evaluate(() => q1.every((q) => q.options.length >= 2 && q.answer >= 0 && q.answer < q.options.length && typeof q.explain === "string"), "每题有选项、答案与解释");
  evaluate(() => new Set(q1.map((q) => q.type)).size >= 2, `题目覆盖多个类别（${q1.map((q) => q.type).join("、")}）`);
  const quizStart = P._createQuiz();
  evaluate(() => quizStart.ok, "可以开始当日挑战");
  const entry = P._data().quiz[quizStart.entry.date];
  evaluate(() => Array.isArray(entry.questions) && entry.questions.length === 5, "开始答题时保存题目快照（数据载入前后题目不漂移）");
  const todayQ = quizStart.questions;
  // 第 1 题答对
  let res = P._submitAnswer(0, todayQ[0].answer);
  evaluate(() => res.ok && res.correct === true && res.credited === 20, `答对一题 +20（${res.credited}）`);
  evaluate(() => P._data().points.balance === 20, `积分余额更新为 20（${P._data().points.balance}）`);
  // 第 2 题答错
  const wrong = (todayQ[1].answer + 1) % todayQ[1].options.length;
  res = P._submitAnswer(1, wrong);
  evaluate(() => res.ok && res.correct === false && res.credited === 0, "答错不扣分");
  evaluate(() => P._data().points.balance === 20, "答错后余额不变");
  // 重复提交同一题被拒
  res = P._submitAnswer(1, wrong);
  evaluate(() => !res.ok, "同一题不能重复提交");
  // 第 3 题答对，第 4 题答对，第 5 题答对 → 完成 3 对 2 错 = 4*20? 实际：Q1 对、Q2 错、Q3-Q5 对 = 4 对
  P._submitAnswer(2, todayQ[2].answer);
  P._submitAnswer(3, todayQ[3].answer);
  res = P._submitAnswer(4, todayQ[4].answer);
  evaluate(() => res.ok && res.finished === true, "五题完成后进入结果状态");
  evaluate(() => P._data().points.balance === 80, `4/5 题答对只得基础分，不发全对奖励（余额 ${P._data().points.balance}）`);
  evaluate(() => P._data().quiz[entry.date].finished === true && P._data().quiz[entry.date].correctCount === 4, "结果记录正确（4/5）");
  evaluate(() => P._data().progress.answered === 5 && P._data().progress.correct === 4, "累计答题与正确数统计");
  res = P._submitAnswer(4, todayQ[4].answer);
  evaluate(() => !res.ok, "完成后不能再答题 / 领取积分");
  evaluate(() => P._data().achievements.some((a) => a.id === "first_serve"), "完成 Quiz 解锁 First Serve");
  evaluate(() => !P._data().achievements.some((a) => a.id === "perfect_game"), "未全对不解锁 Perfect Game");
  evaluate(() => JSON.parse(store.get("courtAndConnections.v1")).points.balance === 80, "积分写入 LocalStorage（4/5 只累计基础分）");
  evaluate(() => JSON.parse(store.get("courtAndConnections.v1")).quiz[entry.date].answers.length === 5, "答题进度写入 LocalStorage（刷新保留）");

  // 6. 连续多日答题：累计 50 题解锁 Tennis Scholar（直接写入进度数据验证成就判定）
  const d2 = P._data();
  d2.progress.correct = 50;
  P._setData(d2);
  evaluate(() => P._achievements().find((a) => a.id === "scholar").unlocked, "累计答对 50 题解锁 Tennis Scholar");

  // 7. 收藏 10 位球员解锁 Collector
  const players10 = [...state.players.values()].slice(0, 10);
  for (const p of players10.slice(1)) P.toggleFav("player", p.id, { name: p.name, ioc: p.ioc });
  evaluate(() => P._data().favs.players.length >= 10 && P._achievements().find((a) => a.id === "collector").unlocked, `收藏 10 位球员解锁 Collector（${P._data().favs.players.length}）`);

  // 8. Explorer 与 Rivalry Hunter
  const cities10 = [...state.cities.values()].slice(0, 10);
  for (const c of cities10) P.recordExploreCity(c.key);
  evaluate(() => P._achievements().find((a) => a.id === "explorer").unlocked, "探索 10 个城市解锁 Explorer");
  const plist = [...state.players.values()].slice(0, 12);
  for (let i = 0; i < 10; i += 1) P.recordRivalry(plist[i].id, plist[i + 1].id);
  evaluate(() => P._achievements().find((a) => a.id === "rivalry_hunter").unlocked, "查看 10 组交手关系解锁 Rivalry Hunter");

  // 9. Store：兑换、积分扣除、不可重复兑换、积分不足禁止
  let d = P._data(); d.points.balance = 2000; P._setData(d);
  const buy1 = P._redeem("pc-atp-federer");
  evaluate(() => buy1.ok === true && P._data().points.balance === 1980, `球员卡统一扣 20 分（余额 ${P._data().points.balance}）`);
  evaluate(() => P._data().cards.some((c) => c.id === "pc-atp-federer"), "兑换后卡片进入 My Cards");
  const buy2 = P._redeem("pc-atp-federer");
  evaluate(() => buy2.ok === false && /已经拥有/.test(buy2.message), "已拥有的卡片不能重复兑换");
  const buy3 = P._redeem("tc-wimbledon");
  evaluate(() => buy3.ok === true && P._data().points.balance === 1960, `赛事卡统一扣 20 分（余额 ${P._data().points.balance}）`);
  const buy4 = P._redeem("pc-atp-murray");
  evaluate(() => buy4.ok === true && P._data().points.balance === 1940, `球员卡统一扣 20 分（余额 ${P._data().points.balance}）`);
  const buy5 = P._redeem("pc-wta-serena");
  evaluate(() => buy5.ok === true && P._data().points.balance === 1920, "统一价格后积分足够仍可兑换");
  evaluate(() => P._data().cards.length === 4, "已拥有卡片数为 4");

  // 10. 导出 / 导入
  const exported = P._export();
  const parsed = JSON.parse(exported);
  evaluate(() => parsed.data && parsed.data.favs.players.length >= 10 && parsed.data.points.ledger.length > 0, "导出 JSON 含收藏与积分流水");
  const before = P._data().favs.players.length;
  P.toggleFav("player", djokovic.id, { name: djokovic.name });
  evaluate(() => P._data().favs.players.length !== before, "导入前人为改动收藏");
  const imported = P._import(exported);
  evaluate(() => imported.ok && P._data().favs.players.length === parsed.data.favs.players.length, "导入 JSON 恢复收藏");
  evaluate(() => P._data().points.balance === parsed.data.points.balance && P._data().cards.length === parsed.data.cards.length, "导入 JSON 恢复积分与卡片");
  const badImport = P._import('{"foo":1}');
  evaluate(() => badImport.ok === false, "非法 JSON 被拒绝");

  // 11. My Tennis 渲染
  doc.documentElement.dataset.page = "mytennis";
  P.render();
  const profileHtml = doc.getElementById("profileCard").innerHTML;
  evaluate(() => profileHtml.includes("积分余额") && profileHtml.includes(new Intl.NumberFormat("zh-CN").format(P._data().points.balance)), "My Tennis 显示积分余额");
  evaluate(() => profileHtml.includes("收藏球员") && profileHtml.includes("成就徽章"), "My Tennis 显示收藏与成就统计");
  evaluate(() => doc.getElementById("achievementList").innerHTML.includes("First Serve"), "My Tennis 渲染成就徽章");
  evaluate(() => doc.getElementById("myCards").innerHTML.includes("tcard"), "My Tennis 渲染 My Cards");
  evaluate(() => doc.getElementById("pointLedger").innerHTML.includes("ledger"), "My Tennis 渲染积分流水");
  evaluate(() => doc.getElementById("favList").innerHTML.includes("fav-item"), "My Tennis 渲染收藏列表");
  evaluate(() => doc.getElementById("myCards").innerHTML.includes("Roger Federer"), "已兑换卡片出现在 My Cards");

  // 12. Store 与 Quiz 渲染
  doc.documentElement.dataset.page = "store";
  P.render();
  evaluate(() => doc.getElementById("storePlayers").innerHTML.includes("tcard") && doc.getElementById("storeTournaments").innerHTML.includes("tcard"), "Store 渲染球员卡与赛事卡");
  evaluate(() => doc.getElementById("storePlayers").innerHTML.includes("积分"), "Store 显示兑换价格");
  evaluate(() => doc.getElementById("storeTournaments").innerHTML.includes("Wimbledon"), "Store 含大满贯赛事卡");
  evaluate(() => doc.getElementById("storeOwned").innerHTML.includes("Roger Federer"), "Store 的 My Cards 区块显示已拥有卡片");
  doc.documentElement.dataset.page = "quiz";
  P.render();
  const quizHtml = doc.getElementById("quizRoot").innerHTML;
  evaluate(() => quizHtml.includes("quiz-result"), "Quiz 页面已完成后显示结果");

  console.log(results.map((r) => `${r.ok ? "PASS" : "FAIL"}  ${r.label}`).join("\n"));
  console.log(errors.length ? `\n${errors.length} 项失败` : "\n全部通过");
  process.exit(errors.length ? 1 : 0);
}, 1500);
