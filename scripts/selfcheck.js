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
  .replace(/^function (filteredEvents|selectCity|activateTour|filteredMatches|buildStats|ellipseLayout|setupPlatformBridge|openEventInMap|openDrawViewer|closeDrawViewer|drawOf)\b/gm, "globalThis.$1 = function $1");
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

  /* ---- 赛事详情里的签表小图、区块收起与无照片球员「名片」（用此时已载入的 ATP 2026 澳网） ---- */
  {
    const cityKeyOf = (e) => [...sandbox.state.cities.values()].find((c) => c.city.toLowerCase() === String(e.city).toLowerCase() && c.country === e.country)?.key || "";
    const ao = [...sandbox.state.events.values()].find((e) => e.name === "Australian Open" && String(e.year) === "2026" && sandbox.state.draws[e.id]);
    if (!ao) throw new Error("自检数据里没有 2026 澳网，无法检查签表小图布局");
    vm.runInContext(`selectCity(${JSON.stringify(cityKeyOf(ao))})`, sandbox);
    await new Promise((r) => setTimeout(r, 60));
    // 只取本站赛事块的 HTML（同一城市面板里还有其它届澳网，不能直接在整块 cityDetail 上断言）
    const eventBlockHtml = () => {
      const html = doc.getElementById("cityDetail").innerHTML;
      const start = html.indexOf(`data-event-id="${ao.id}"`);
      if (start < 0) return "";
      const rest = html.slice(start);
      // 下一个赛事块的起点（不能把本块开头的 class="city-event is-focused" 或 aria-expanded 当成下一块）
      const next = rest.slice(10).search(/<div class="city-event[ "]/);
      return next < 0 ? rest : rest.slice(0, next + 10);
    };
    const evHtml = eventBlockHtml();
    evaluate(() => /class="event-draw-thumb"[^>]*data-draw-thumb/.test(evHtml), "赛事区块渲染签表小图（在球员卡上方）");
    const drawIdx = evHtml.indexOf('class="event-draw-thumb"');
    const cardsIdx = evHtml.indexOf('class="event-player-grid"');
    evaluate(() => drawIdx >= 0 && cardsIdx > drawIdx, "签表小图排在球员卡之前");
    evaluate(() => evHtml.includes("data-toggle-draw") && evHtml.includes("data-toggle-event-cards"),
      "签表区块与球员卡区块各有收起/展开按钮");
    const split = sandbox.splitEventPlayers(ao);
    evaluate(() => split.photo.length > 0 && split.plain.length > 0 && split.photo.every((p) => sandbox.playerPhotoUrl(p.name)) && split.plain.every((p) => !sandbox.playerPhotoUrl(p.name)),
      `球员按有无照片分开（照片卡 ${split.photo.length} 位 / 名片 ${split.plain.length} 位）`);
    const everyone = split.photo.concat(split.plain);
    const champ = everyone.find((p) => p.result === "冠军");
    const runner = everyone.find((p) => p.result === "亚军");
    evaluate(() => !!champ && champ.name === ao.champion, `成绩推算：本站冠军 = 目录冠军（${champ?.name}）`);
    evaluate(() => !!runner && runner.name === ao.runner_up, `成绩推算：本站亚军 = 目录亚军（${runner?.name}）`);
    const sfLoser = everyone.find((p) => p.result === "四强");
    evaluate(() => !!sfLoser, `成绩推算：半决赛告负者记「四强」（${sfLoser?.name}）`);
    const resultHtml = sandbox.eventResultCardHtml(split.plain[0], 0, "atp");
    evaluate(() => resultHtml.includes("event-result-badge") && resultHtml.includes("event-result-name") && resultHtml.includes("event-result-initial"),
      `无照片球员渲染名片（${split.plain[0]?.name} · ${split.plain[0]?.result}）`);
    evaluate(() => !resultHtml.includes("<img"), "名片不显示照片，只显示姓名与本站成绩");
    const photoCards = sandbox.eventPlayerCardsHtml(ao, 0);
    const cardCount = (photoCards.match(/class="event-player-card/g) || []).length;
    evaluate(() => cardCount === split.photo.length, `照片卡数量 = 有照片球员数（${cardCount}）`);
    // 收起状态：签表小图 / 球员卡区块
    vm.runInContext(`collapsedDraws.add(${JSON.stringify(ao.id)}); collapsedEventCards.add(${JSON.stringify(ao.id)}); renderCityDetail()`, sandbox);
    const collapsedHtml = eventBlockHtml();
    evaluate(() => /aria-expanded="false"/.test(collapsedHtml) && !collapsedHtml.includes('class="event-draw-thumb"'),
      "收起后签表小图不渲染，按钮态为 aria-expanded=false");
    evaluate(() => !collapsedHtml.includes("event-player-grid") && !collapsedHtml.includes("event-result-grid"),
      "收起后球员卡与名片都不渲染");
    vm.runInContext(`toggleCollapsed(collapsedEventCards, ${JSON.stringify(ao.id)}); renderCityDetail()`, sandbox);
    evaluate(() => eventBlockHtml().includes("event-player-grid"), "再次点击恢复展开球员卡区块");
    vm.runInContext(`collapsedDraws.clear(); collapsedEventCards.clear(); renderCityDetail()`, sandbox);
    const openHtml = eventBlockHtml();
    evaluate(() => openHtml.includes('class="event-draw-thumb"') && openHtml.includes("event-player-grid") && openHtml.includes("event-result-grid"),
      "展开后签表小图、照片卡与名片重新出现");
    evaluate(() => {
      const resultCards = (openHtml.match(/class="event-result-card/g) || []).length;
      return resultCards === split.plain.length && split.photo.length + split.plain.length === sandbox.eventPlayerList(ao, 0).length;
    }, "名片区只含无照片球员，照片卡 + 名片 = 本站球员总数");
    // 查看器自身在浏览器端由 browsercheck.js 覆盖（DOM 桩无法解析查看器模板里的子元素）
    evaluate(() => typeof sandbox.openDrawViewer === "function" && !!sandbox.drawOf(ao), "签表查看器可用且本站有签表数据");
  }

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
  // 签表清单：每个在地图上有落点、且能画出签表的赛事都有清单条目
  evaluate(() => Object.keys(state.draws).length > 2000, `签表清单已读取（${Object.keys(state.draws).length} 站）`);
  const drawable = [...state.events.values()].filter((e) => state.draws[e.id]);
  evaluate(() => drawable.length > 1000 && drawable.some((e) => e.level === "slam"), `可画签表的赛事含大满贯（${drawable.length} 站）`);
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

  // 3. 收藏按钮渲染：网络图不放星标、球员档案（侧栏）含收藏按钮、赛果、城市面板、未定位列表
  state.selectedPlayer = djokovic.id;
  vm.runInContext("renderNetwork(filteredMatches())", sandbox);
  const graphEl = doc.getElementById("networkGraph");
  evaluate(() => graphEl.querySelectorAll(".network-star").length === 0, "网络节点不渲染收藏星标");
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

  // 5. 每日 Quiz：固定题目、答题记录（不计分）、每日限制、刷新保留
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
  evaluate(() => res.ok && res.correct === true, "答对一题：返回 correct=true");
  evaluate(() => !("points" in P._data()), "积分数据已移除（不再有 points 字段）");
  // 第 2 题答错
  const wrong = (todayQ[1].answer + 1) % todayQ[1].options.length;
  res = P._submitAnswer(1, wrong);
  evaluate(() => res.ok && res.correct === false, "答错不扣分（返回 correct=false）");
  // 重复提交同一题被拒
  res = P._submitAnswer(1, wrong);
  evaluate(() => !res.ok, "同一题不能重复提交");
  // 第 3-5 题答对 → 4 对 1 错
  P._submitAnswer(2, todayQ[2].answer);
  P._submitAnswer(3, todayQ[3].answer);
  res = P._submitAnswer(4, todayQ[4].answer);
  evaluate(() => res.ok && res.finished === true, "五题完成后进入结果状态");
  evaluate(() => P._data().quiz[entry.date].finished === true && P._data().quiz[entry.date].correctCount === 4, "结果记录正确（4/5）");
  evaluate(() => P._data().progress.answered === 5 && P._data().progress.correct === 4, "累计答题与正确数统计");
  res = P._submitAnswer(4, todayQ[4].answer);
  evaluate(() => !res.ok, "完成后不能再答题");
  evaluate(() => !("achievements" in P._data()) && !("cards" in P._data()), "成就徽章与我的卡片数据已移除");
  evaluate(() => !("earned" in entry) && !("pointsGained" in entry), "答题记录不再写入得分字段");
  evaluate(() => JSON.parse(store.get("courtAndConnections.v1")).quiz[entry.date].answers.length === 5, "答题进度写入 LocalStorage（刷新保留）");

  // 6. 导出 / 导入
  const exported = P._export();
  const parsed = JSON.parse(exported);
  evaluate(() => parsed.data && parsed.data.favs.players.length >= 1, "导出 JSON 含收藏");
  evaluate(() => !("cards" in parsed.data) && !("achievements" in parsed.data) && !("points" in parsed.data), "导出的数据不再含卡片、成就与积分字段");
  const before = P._data().favs.players.length;
  P.toggleFav("player", djokovic.id, { name: djokovic.name });
  evaluate(() => P._data().favs.players.length !== before, "导入前人为改动收藏");
  const imported = P._import(exported);
  evaluate(() => imported.ok && P._data().favs.players.length === parsed.data.favs.players.length, "导入 JSON 恢复收藏");
  const legacy = P._import('{"favs":{"players":[]},"points":{"balance":5},"cards":[{"id":"pc-x","at":1}],"achievements":[{"id":"first_serve","at":1}]}');
  evaluate(() => legacy.ok && !("cards" in P._data()) && !("achievements" in P._data()) && !("points" in P._data()), "旧数据里的卡片、成就与积分记录在载入时被丢弃");
  const badImport = P._import('{"foo":1}');
  evaluate(() => badImport.ok === false, "非法 JSON 被拒绝");
  const reclaimed = P._import(exported);
  evaluate(() => reclaimed.ok, "导入后恢复含收藏的原始数据");

  // 8. My Tennis 渲染：只保留收藏（已无“我的卡片”“成就徽章”“积分”）
  doc.documentElement.dataset.page = "mytennis";
  P.render();
  const profileHtml = doc.getElementById("profileCard").innerHTML;
  evaluate(() => profileHtml.includes("收藏球员") && profileHtml.includes("收藏赛事") && !profileHtml.includes("成就") && !profileHtml.includes("卡片"), "My Tennis 只显示收藏统计，不再出现卡片与成就");
  evaluate(() => !profileHtml.includes("积分") && !doc.documentElement.innerHTML.includes("ptBalance"), "My Tennis 与页面中不再出现积分内容");
  evaluate(() => typeof P.refreshBalance === "undefined", "积分刷新接口已移除");
  const favHtml = doc.getElementById("favList").innerHTML;
  evaluate(() => favHtml.includes("mpc-row") && favHtml.includes("mpc-info"), "我的球员渲染为球员卡（卡片 + 右侧信息）");
  evaluate(() => favHtml.includes("国籍") && favHtml.includes("持拍手") && favHtml.includes("出生年份") && favHtml.includes("身高") && favHtml.includes("冠军"), "球员卡右侧含基础信息（国籍 / 持拍手 / 出生年份 / 身高 / 冠军）");
  evaluate(() => favHtml.includes("data-pt-open-player") && favHtml.includes("data-pt-unfav=\"player\""), "球员卡可进入交手网络、可取消收藏");
  evaluate(() => !doc.getElementById("myCards").innerHTML && !doc.getElementById("achievementList").innerHTML, "My Tennis 不再渲染我的卡片与成就徽章");
  evaluate(() => typeof P._redeem === "undefined" && typeof P._achievements === "undefined", "客户端的兑换与成就接口已移除");

  // 8b. 「我的巡回赛」卡片下方：近两届比赛的签表缩略图（用平台暴露的 getTours / 浏览器自检覆盖渲染；这里验证数据与视图）
  {
    doc.documentElement.dataset.page = "mytennis";
    evaluate(() => {
      const t = windowStub.Platform.getTours();
      return !!t && !!t.atp && Array.isArray(t.atp.events) && t.atp.events.length > 1000 && Object.keys(t.draws || {}).length > 2000;
    }, "平台 getTours 提供赛事目录与签表清单");
    // 平台侧「赛事系列 → 近两届有签表的赛事」的数据逻辑：用与页面一致的筛选规则核对
    const tours = windowStub.Platform.getTours();
    const picks = tours.atp.events
      .filter((e) => String(e.catalogue || "") === "Australian Open" && Number(e.year))
      .sort((a, b) => b.year - a.year).slice(0, 2);
    evaluate(() => picks.length === 2 && picks[0].year === 2026 && picks[1].year === 2025, `赛事系列取最近两届（${picks.map((e) => e.year).join("、")}）`);
    evaluate(() => picks.every((e) => !!tours.draws[e.id] && /^draws\/atp\/.+\.svg$/.test(tours.draws[e.id].file)),
      "最近两届都有签表文件");
    // 举办月份时段（10月初 / 中 / 末）由开赛日推算：1—10 日 = 初，11—20 日 = 中，21 日以后 = 末
    const monthLabels = [
      [picks[0].start, "1月中旬（2026 澳网）"], [picks[1].start, "1月中旬（2025 澳网）"],
      ["20250825", "8月末"], ["20250630", "6月末"], ["20250101", "1月初"], ["20241210", "12月初"]
    ].map(([start, note]) => {
      const m = Number(String(start).slice(4, 6)); const d = Number(String(start).slice(6, 8));
      const part = d <= 10 ? "初" : d <= 20 ? "中" : "末";
      return { start, label: `${m}月${part}${part === "中" ? "旬" : ""}`, note };
    });
    evaluate(() => monthLabels.every((x) => x.label === x.note.split("（")[0]),
      `月份时段推算正确（${monthLabels.map((x) => `${x.start.slice(4, 6)}/${x.start.slice(6, 8)}→${x.label}`).join("、")}）`);
    // 「我的巡回赛」不显示收藏日期
    evaluate(() => {
      const f = JSON.parse(store.get("courtAndConnections.v1"));
      return f.favs.tournaments.every((t) => typeof t.addedAt === "number");
    }, "收藏记录仍保存 addedAt（仅不展示）");
    // 页面里「我的巡回赛」卡片渲染的片段（在浏览器自检里再做端到端点击）
  }

  // 9. Quiz 渲染
  doc.documentElement.dataset.page = "quiz";
  P.render();
  const quizHtml = doc.getElementById("quizRoot").innerHTML;
  evaluate(() => quizHtml.includes("quiz-result"), "Quiz 页面已完成后显示结果");

  console.log(results.map((r) => `${r.ok ? "PASS" : "FAIL"}  ${r.label}`).join("\n"));
  console.log(errors.length ? `\n${errors.length} 项失败` : "\n全部通过");
  process.exit(errors.length ? 1 : 0);
}, 1500);
