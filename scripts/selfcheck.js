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
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === "class") this.className = v; }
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
  querySelector() { return null; }
  querySelectorAll(sel) { return collectMatches(this, sel); }
  closest() { return null; }
  contains() { return false; }
  scrollIntoView() {}
  get clientWidth() { return 1000; }
}

function walk(node, fn) {
  for (const child of node.children || []) { fn(child); walk(child, fn); }
}

function collectMatches(root, selector) {
  const out = [];
  walk(root, (node) => {
    if (selector.startsWith(".")) {
      if (node.classList.contains(selector.slice(1))) out.push(node);
    } else if (selector.startsWith("#")) {
      if (node.attributes.id === selector.slice(1)) out.push(node);
    } else if (selector === "option") {
      if (node.tagName === "OPTION") out.push(node);
    } else if (selector === "[data-page-link]") {
      if (node.attributes["data-page-link"]) out.push(node);
    }
  });
  return out;
}

const ids = new Map();
const doc = {
  documentElement: new Node("html"),
  getElementById(id) {
    if (!ids.has(id)) { const n = new Node("div"); n.attributes.id = id; ids.set(id, n); }
    return ids.get(id);
  },
  createElementNS(ns, tag) { return new Node(tag); },
  createElement(tag) { return new Node(tag); },
  querySelectorAll(sel) {
    return [];
  },
  addEventListener() {}
};
const modes = ["top", "ego"];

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

const sandbox = {
  console,
  document: doc,
  window: { matchMedia: () => ({ matches: false }), addEventListener() {}, scrollTo() {} },
  fetch: stubFetch,
  setTimeout, setInterval: () => 0, clearInterval() {}, Intl, URLSearchParams, Math, JSON, Promise,
  Number, String, Object, Array, Map, Set, Error
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const code = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
// 把脚本内的顶层 const 提升为全局，便于自检读取状态
const patched = code.replace(/^const (state|LEVELS|cache) =/gm, "var $1 =")
  .replace(/^const byId =/gm, "var byId =")
  .replace(/^function (filteredEvents|selectCity|activateTour|filteredMatches|buildStats|ellipseLayout)\b/gm, "globalThis.$1 = function $1");
vm.runInContext(patched, sandbox, { filename: "app.js" });
vm.runInContext("init()", sandbox);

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

  console.log(results.map((r) => `${r.ok ? "PASS" : "FAIL"}  ${r.label}`).join("\n"));
  console.log(errors.length ? `\n${errors.length} 项失败` : "\n全部通过");
  process.exit(errors.length ? 1 : 0);
}, 1500);
