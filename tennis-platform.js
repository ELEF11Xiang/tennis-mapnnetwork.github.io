/* =============================================================
   球场之上 · 个性化平台（Personalized Tennis Platform）
   -------------------------------------------------------------
   功能：My Tennis 个人主页与收藏 / Tennis Daily Quiz 每日挑战 /
         Tennis Store 积分商店 / Achievements 成就徽章

   数据模型（全部存 LocalStorage，不重复存储赛果本体）：
     favs: {
       players:    [{ id, name, ioc, addedAt }]   // 球员 ID 来自球员表 / 赛果
       matches:    [{ id, addedAt }]               // id = `${tid}|${date}|${round}|${w}|${l}`
       events:     [{ id, addedAt, name, year, tour }]  // id = 赛事目录 id，如 atp:2024-580
       tournaments:[{ id, addedAt, tag, name, tour }]  // id = `${tour}:${catalogue tag}` 赛事系列
     }
     quiz:   { [日期]: { date, tour, index, answers[], total } }
     progress: { answered, correct, perfectDays, firstQuizDone, firstQuizDate }
     points: { balance, ledger: [{ id, at, delta, reason, ref }] }
     cards:  [{ id, at }]                    // 运动卡“卡架”：卡面数据在 data/collectibles.json
     achievements: [{ id, at }]              // 徽章定义在下面的 ACHIEVEMENTS
     profile: { nickname }
     explore: { cities: [...], rivalries: [...] } // Explorer / Rivalry Hunter 的计数依据

   积分规则：每答对一题 +20（看提示后 +15）；当日五题全对额外 +20；答错不扣分。
   商店：球员卡 Common 100 / Rare 250 / Epic 500 / Legendary 1000；赛事卡 500.
   所有界面文字与赛果一致用中文，卡片名与赛事名沿用原数据。
   ============================================================= */
(function () {
  "use strict";

  const STORE_KEY = "courtAndConnections.v1";
  const PLATFORM = () => (typeof window !== "undefined" ? (window.Platform || (window.Platform = {})) : (globalThis.Platform || (globalThis.Platform = {})));
  const SAVE_VERSION = 1;
  const MAX_PLAYS_PER_DAY = 1;
  const QUESTIONS_PER_DAY = 5;
  const POINTS = { correct: 20, hintedCorrect: 15, completeBonus: 20, dailyCap: 120 };

  const RARITY = {
    common:    { label: "Common",    zh: "普通", price: 100, rank: 0, color: "#8c8a7e" },
    rare:      { label: "Rare",      zh: "稀有", price: 250, rank: 1, color: "#3f7fbf" },
    epic:      { label: "Epic",      zh: "史诗", price: 500, rank: 2, color: "#8c5aa8" },
    legendary: { label: "Legendary", zh: "传奇", price: 1000, rank: 3, color: "#c2542b" }
  };
  const RARITY_ORDER = ["common", "rare", "epic", "legendary"];
  const SURFACE_ZH = { Hard: "硬地", Clay: "红土", Grass: "草地", Carpet: "地毯" };
  
  const ACHIEVEMENTS = [
    { id: "first_serve",    name: "First Serve",    zh: "第一次发球",   desc: "完成第一次 Quiz。",                  icon: "🎾", goal: (s) => s.stats.quizDays >= 1 },
    { id: "perfect_game",   name: "Perfect Game",   zh: "完美一局",     desc: "一天答对五道题。",                  icon: "🏆", goal: (s) => s.stats.perfectDays >= 1 },
    { id: "scholar",        name: "Tennis Scholar", zh: "网球学者",     desc: "累计答对 50 道题。",                icon: "📚", goal: (s) => s.stats.correct >= 50, progress: (s) => Math.min(s.stats.correct, 50) },
    { id: "collector",      name: "Collector",      zh: "收藏家",       desc: "收藏 10 位球员。",                  icon: "⭐", goal: (s) => s.favs.players.length >= 10, progress: (s) => Math.min(s.favs.players.length, 10) },
    { id: "explorer",       name: "Explorer",       zh: "探索者",       desc: "探索 10 个不同赛事城市。",          icon: "🧭", goal: (s) => s.explore.cities.length >= 10, progress: (s) => Math.min(s.explore.cities.length, 10) },
    { id: "rivalry_hunter", name: "Rivalry Hunter", zh: "宿敌猎手",     desc: "查看 10 组球员交手关系。",          icon: "🤝", goal: (s) => s.explore.rivalries.length >= 10, progress: (s) => Math.min(s.explore.rivalries.length, 10) }
  ];

  /* ------------------------------ 工具 ------------------------------ */
  const $ = (id) => (root && root.getElementById ? root.getElementById(id) : document.getElementById(id));
  const Q = (sel, scope = root) => (scope && scope.querySelector ? scope.querySelector(sel) : document.querySelector(sel));
  const QA = (sel, scope = root) => (scope && scope.querySelectorAll ? Array.from(scope.querySelectorAll(sel)) : Array.from(document.querySelectorAll(sel)));
  const DOC = () => (root && root.documentElement ? root : document);
  const escHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n) => new Intl.NumberFormat("zh-CN").format(Number(n) || 0);
  const pad2 = (n) => String(n).padStart(2, "0");

  function padNumber(d) { return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`; }
  /** 本地日期的 YYYY-MM-DD。题目固定、积分不可重复领取都以它为准。 */
  function localDateKey(date) { const d = date || (root && root._now ? root._now() : new Date()); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function dateLabelFromKey(key) { const [y, m, d] = String(key).split("-"); return `${y}-${m}-${d}`; }

  function hash32(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  }
  function seededRandom(seed) {
    let t = seed >>> 0;
    return () => {
      t += 0x6D2B79F5;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffleWithRng(rng, list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function matchKeyOf(m) { return [m.tid, m.date, m.round, m.w, m.l].join("|"); }
  function favKey(kind, id) { return `${kind}:${id}`; }
  function cityKeyOfEvent(e) {
    if (!e || !e.city) return "";
    const norm = (v) => String(v || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/['’`]/g, "").replace(/[^A-Za-z0-9\s]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
    const country = e.country === "United States of America" ? "United States" : e.country;
    return `${norm(e.city)}|${norm(country)}`;
  }
  function levelZh(level) {
    const info = ((typeof LEVELS !== "undefined" && LEVELS) || (typeof window !== "undefined" && window.LEVELS) || {})[level];
    return info ? info.label : (level || "赛事");
  }
  function surfaceZh(s) { return SURFACE_ZH[s] || s || ""; }
  function roundZh(r) { return ({ R128: "首轮", R64: "第二轮", R32: "第三轮", R16: "16 强", QF: "1/4 决赛", SF: "半决赛", F: "决赛", RR: "循环赛", ER: "附加赛", BR: "铜牌赛" }[r] || r || ""); }

  /* ------------------------------ 状态 ------------------------------ */
  function emptyData() {
    const quizSeed = typeof crypto !== "undefined" && crypto.getRandomValues
      ? Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join("")
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    return {
      version: SAVE_VERSION,
      profile: { nickname: "" },
      favs: { players: [], matches: [], events: [], tournaments: [] },
      quiz: {},
      progress: { answered: 0, correct: 0, perfectDays: 0, firstQuizDone: false },
      points: { balance: 0, ledger: [] },
      cards: [],
      achievements: [],
      explore: { cities: [], rivalries: [] },
      meta: { created: null, updated: null, playsByDay: {}, quizSeed },
      achievementsAt: {}
    };
  }

  let data = emptyData();
  let toastTimer = null;
  let root = null;

  /* ------------------------------ 存储 ------------------------------ */
  function storageAvailable() {
    try {
      const k = "__pt_test__";
      window.localStorage.setItem(k, "1");
      window.localStorage.removeItem(k);
      return true;
    } catch (error) { return false; }
  }
  const HAS_STORAGE = storageAvailable();

  function normalizeData(raw) {
    const base = emptyData();
    if (!raw || typeof raw !== "object") return base;
    const pick = (v) => (Array.isArray(v) ? v : []);
    const favs = raw.favs && typeof raw.favs === "object" ? raw.favs : {};
    base.profile.nickname = String(raw.profile?.nickname || "").slice(0, 24);
    base.favs.players = pick(favs.players).filter((x) => x && x.id != null).map((x) => ({ id: String(x.id), name: String(x.name || ""), ioc: String(x.ioc || ""), addedAt: Number(x.addedAt) || Date.now() }));
    base.favs.matches = pick(favs.matches).filter((x) => x && x.id).map((x) => ({ id: String(x.id), addedAt: Number(x.addedAt) || Date.now() }));
    base.favs.events = pick(favs.events).filter((x) => x && x.id).map((x) => ({ id: String(x.id), addedAt: Number(x.addedAt) || Date.now(), name: String(x.name || ""), year: Number(x.year) || 0, tour: x.tour === "wta" ? "wta" : "atp" }));
    base.favs.tournaments = pick(favs.tournaments).filter((x) => x && x.id).map((x) => ({ id: String(x.id), addedAt: Number(x.addedAt) || Date.now(), tag: String(x.tag || ""), name: String(x.name || ""), tour: x.tour === "wta" ? "wta" : "atp" }));
    base.quiz = raw.quiz && typeof raw.quiz === "object" ? raw.quiz : {};
    base.progress = { ...base.progress, ...(raw.progress && typeof raw.progress === "object" ? raw.progress : {}) };
    base.progress.answered = Number(base.progress.answered) || 0;
    base.progress.correct = Number(base.progress.correct) || 0;
    base.progress.perfectDays = Number(base.progress.perfectDays) || 0;
    base.progress.firstQuizDone = Boolean(base.progress.firstQuizDone);
    base.points = { balance: Number(raw.points?.balance) || 0, ledger: pick(raw.points?.ledger) };
    base.cards = pick(raw.cards).filter((x) => x && x.id).map((x) => ({ id: String(x.id), at: Number(x.at) || Date.now() }));
    base.achievements = pick(raw.achievements).filter((x) => x && x.id).map((x) => ({ id: String(x.id), at: Number(x.at) || Date.now() }));
    base.explore = { cities: [...new Set(pick(raw.explore?.cities).map(String))], rivalries: [...new Set(pick(raw.explore?.rivalries).map(String))] };
    base.meta = { ...base.meta, ...(raw.meta && typeof raw.meta === "object" ? raw.meta : {}) };
    base.meta.playsByDay = base.meta.playsByDay && typeof base.meta.playsByDay === "object" ? base.meta.playsByDay : {};
    base.achievementsAt = raw.achievementsAt && typeof raw.achievementsAt === "object" ? raw.achievementsAt : {};
    return base;
  }

  function load() {
    if (!HAS_STORAGE) { data = emptyData(); return; }
    try {
      const raw = window.localStorage.getItem(STORE_KEY);
      if (raw) data = normalizeData(JSON.parse(raw));
    } catch (error) {
      console.warn("个人数据读取失败，已使用空白档案", error);
      data = emptyData();
    }
  }

  function save() {
    data.meta.updated = Date.now();
    if (!data.meta.created) data.meta.created = data.meta.updated;
    if (!HAS_STORAGE) return;
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch (error) {
      console.warn("个人数据保存失败", error);
      showToast("保存失败：浏览器存储不可用或已满。", "warn");
    }
  }

  /* ------------------------------ 积分 ------------------------------ */
  function addLedger(delta, reason, ref) {
    data.points.balance = Math.max(0, (Number(data.points.balance) || 0) + delta);
    data.points.ledger.push({ id: `l${Date.now()}${Math.floor(Math.random() * 1000)}`, at: Date.now(), delta, reason, ref: ref || "" });
    if (data.points.ledger.length > 500) data.points.ledger = data.points.ledger.slice(-500);
  }

  function canAfford(price) { return (data.points.balance || 0) >= price; }

  /* ------------------------------ 收藏 ------------------------------ */
  function isFav(kind, id) {
    if (kind === "player") return data.favs.players.some((x) => x.id === String(id));
    if (kind === "match") return data.favs.matches.some((x) => x.id === String(id));
    if (kind === "event") return data.favs.events.some((x) => x.id === String(id));
    if (kind === "tournament") return data.favs.tournaments.some((x) => x.id === String(id));
    return false;
  }

  function toggleFav(kind, id, payload = {}) {
    if (kind === "player") {
      const sid = String(id);
      const i = data.favs.players.findIndex((x) => x.id === sid);
      if (i >= 0) { data.favs.players.splice(i, 1); afterChange(`已取消收藏球员 ${payload.name || ""}`.trim()); return false; }
      data.favs.players.push({ id: sid, name: String(payload.name || ""), ioc: String(payload.ioc || ""), addedAt: Date.now() });
      afterChange(`已收藏球员 ${payload.name || ""}`.trim()); return true;
    }
    if (kind === "match") {
      const sid = String(id);
      const i = data.favs.matches.findIndex((x) => x.id === sid);
      if (i >= 0) { data.favs.matches.splice(i, 1); afterChange("已取消收藏比赛"); return false; }
      data.favs.matches.push({ id: sid, addedAt: Date.now() });
      afterChange("已收藏比赛"); return true;
    }
    if (kind === "event") {
      const sid = String(id);
      const i = data.favs.events.findIndex((x) => x.id === sid);
      if (i >= 0) { data.favs.events.splice(i, 1); afterChange("已取消收藏赛事"); return false; }
      data.favs.events.push({ id: sid, addedAt: Date.now(), name: String(payload.name || ""), year: Number(payload.year) || 0, tour: payload.tour === "wta" ? "wta" : "atp" });
      afterChange(`已收藏赛事 ${payload.name || ""}`.trim()); return true;
    }
    if (kind === "tournament") {
      const sid = String(id);
      const i = data.favs.tournaments.findIndex((x) => x.id === sid);
      if (i >= 0) { data.favs.tournaments.splice(i, 1); afterChange("已取消收藏赛事系列"); return false; }
      data.favs.tournaments.push({ id: sid, addedAt: Date.now(), tag: String(payload.tag || ""), name: String(payload.name || ""), tour: payload.tour === "wta" ? "wta" : "atp" });
      afterChange(`已收藏赛事系列 ${payload.name || ""}`.trim()); return true;
    }
    return false;
  }

  function removeFav(kind, id) { return toggleFav(kind, id, {}); }

  function favCounts() {
    return {
      players: data.favs.players.length,
      matches: data.favs.matches.length,
      events: data.favs.events.length,
      tournaments: data.favs.tournaments.length
    };
  }

  /* ------------------------------ 探索计数 ------------------------------ */
  function recordExploreCity(cityKey) {
    const key = String(cityKey || "");
    if (!key) return false;
    if (data.explore.cities.includes(key)) return true;
    data.explore.cities.push(key);
    afterChange("已探索新城市");
    return true;
  }
  function recordRivalry(playerA, playerB) {
    if (!playerA || !playerB || playerA === playerB) return false;
    const key = [String(playerA), String(playerB)].sort().join("|");
    if (data.explore.rivalries.includes(key)) return true;
    data.explore.rivalries.push(key);
    afterChange("已记录一组交手关系");
    return true;
  }

  /* ------------------------------ 成就 ------------------------------ */
  function achievementState() {
    return { stats: { quizDays: Object.keys(data.quiz).length, perfectDays: data.progress.perfectDays, correct: data.progress.correct }, favs: data.favs, explore: data.explore };
  }
  function checkAchievements(silent = false) {
    const state = achievementState();
    const unlocked = [];
    for (const a of ACHIEVEMENTS) {
      if (data.achievements.some((x) => x.id === a.id)) continue;
      if (a.goal(state)) {
        data.achievements.push({ id: a.id, at: Date.now() });
        data.achievementsAt[a.id] = Date.now();
        unlocked.push(a);
      }
    }
    if (unlocked.length && !silent) showToast(`🏅 解锁成就：${unlocked.map((a) => a.name).join("、")}`, "achievement");
    return unlocked;
  }
  function achievementStatus() {
    const state = achievementState();
    return ACHIEVEMENTS.map((a) => {
      const unlocked = data.achievements.some((x) => x.id === a.id);
      return { ...a, unlocked, progress: a.progress ? a.progress(state) : undefined };
    });
  }

  /* ------------------------------ 存卡 ------------------------------ */
  function ownsCard(cardId) { return data.cards.some((c) => c.id === cardId); }
  function cardCatalogEntry(cardId) { return (catalog.cards || []).find((c) => c.id === cardId) || null; }
  function cardPrice(card) {
    return 20;
  }
  function redeemCard(cardId) {
    const card = cardCatalogEntry(cardId);
    if (!card) return { ok: false, message: "卡片不存在" };
    if (ownsCard(cardId)) return { ok: false, message: "你已经拥有这张卡片" };
    const price = cardPrice(card);
    if (!canAfford(price)) return { ok: false, message: `积分不足，还差 ${fmt(price - data.points.balance)} 分` };
    addLedger(-price, `兑换卡片：${cardNameOf(card)}`, cardId);
    data.cards.push({ id: cardId, at: Date.now() });
    afterChange(`兑换成功：${cardNameOf(card)}（-${fmt(price)} 积分）`);
    return { ok: true, card, price };
  }
  function cardNameOf(card) {
    if (!card) return "";
    if (card.kind === "tournament") return card.tournament || card.name || card.id;
    return card.name || card.id;
  }

  // Internal backup hooks remain available to the project's automated self-check.
  function exportData() {
    save();
    return JSON.stringify({ app: "court-and-connections", version: SAVE_VERSION, exportedAt: new Date().toISOString(), data }, null, 2);
  }
  function importData(text) {
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { return { ok: false, message: "不是合法的 JSON 文件" }; }
    const raw = parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed;
    if (!raw || typeof raw !== "object" || !("favs" in raw) || !("points" in raw)) return { ok: false, message: "无法识别的个人数据" };
    data = normalizeData(raw); save(); checkAchievements(true); renderPlatform();
    return { ok: true, message: "导入成功" };
  }

  /* ------------------------------ 提示 ------------------------------ */
  function showToast(message, kind = "info") {
    const el = $("platformToast");
    if (!el) return;
    el.textContent = message;
    el.dataset.kind = kind;
    el.hidden = false;
    el.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.classList.remove("is-visible"); el.hidden = true; }, 2600);
  }

  /* ------------------------------ 目录（卡片与题目用） ------------------------------ */
  const catalog = { cards: [], quiz: [], loaded: false, fetched: false };
  let yearlyTopRanks = new Map();
  const rankNameKey = (value) => String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’'`]/g, "").replace(/[^a-zA-Z0-9]+/g, " ").trim().toLowerCase();

  async function loadCatalog() {
    if (catalog.fetched) return;
    catalog.fetched = true;
    try {
      const res = await fetch("./data/collectibles.json");
      if (res.ok) {
        const json = await res.json();
        catalog.cards = Array.isArray(json.cards) ? json.cards : [];
        catalog.quiz = Array.isArray(json.quiz) ? json.quiz : [];
        const [photoRes, atpRes, wtaRes] = await Promise.all([
          fetch("./images/players/manifest.json"), fetch("./data/players_atp.json"), fetch("./data/players_wta.json")
        ]);
        if (photoRes.ok) {
          const [photoManifest, atpData, wtaData] = await Promise.all([
            photoRes.json(), atpRes.ok ? atpRes.json() : { players: [] }, wtaRes.ok ? wtaRes.json() : { players: [] }
          ]);
          const profileMap = new Map();
          for (const p of atpData.players || []) profileMap.set(p.name.toLowerCase(), { ...p, tour: "atp" });
          for (const p of wtaData.players || []) profileMap.set(p.name.toLowerCase(), { ...p, tour: "wta" });
          const byName = new Map(catalog.cards.filter((c) => c.kind !== "tournament").map((c) => [c.name.toLowerCase(), c]));
          for (const [slug, info] of Object.entries(photoManifest.players || {})) {
            const name = String(info.name || "");
            const profile = profileMap.get(name.toLowerCase());
            const tour = profile?.tour || "atp";
            const prior = byName.get(name.toLowerCase()) || {};
            byName.set(name.toLowerCase(), {
              ...prior, id: prior.id || `pc-${tour}-${slug}`, kind: "player", name, fullName: name, tour,
              ioc: profile?.ioc || "", nationality: profile?.ioc || "", born: profile?.born || "",
              hand: profile?.hand || "", height: profile?.height || "", titles: profile?.titles || 0,
              finals: profile?.finals || 0, rarity: prior.rarity || "common", number: prior.number || slug.toUpperCase(),
              image: `./${info.file || `images/players/${slug}.jpg`}`,
              bestRank: "",
              color: prior.color || (tour === "wta" ? "#7a3358" : "#24513f")
            });
          }
          catalog.cards = [...byName.values(), ...catalog.cards.filter((c) => c.kind === "tournament")];
        }
        const rankRes = await fetch("./排名/all_years_top10.csv");
        if (rankRes.ok) {
          const lines = (await rankRes.text()).trim().split(/\r?\n/);
          for (const line of lines.slice(1)) {
            const [year, tour, rank, ...parts] = line.split(",");
            const key = `${tour.toLowerCase()}|${rankNameKey(parts.join(","))}`;
            const row = { year, rank: Number(rank), tour };
            if (!yearlyTopRanks.has(key) || row.rank < yearlyTopRanks.get(key).rank) yearlyTopRanks.set(key, row);
          }
        }
        catalog.cards = catalog.cards.map((card) => {
          if (card.kind === "tournament") return card;
          const record = yearlyTopRanks.get(`${String(card.tour || "").toLowerCase()}|${rankNameKey(card.fullName || card.name)}`);
          return { ...card, bestRank: record ? `${record.year} 年终第 ${record.rank} 名` : "" };
        });
      }
    } catch (error) {
      // 没有 JSON 目录时退回代码内置的生成器
    }
    catalog.loaded = true;
  }

  /* 内置卡片兜底：与 data/collectibles.json 同构，方便用户后续自行替换 */
  const BUILTIN_PLAYER_CARDS = [
    { id: "pc-atp-federer", kind: "player", name: "Roger Federer", tour: "atp", ioc: "SUI", fullName: "Roger Federer", nationality: "Switzerland", born: "1981-08-08", hand: "R", height: "185", titles: 103, finals: 53, achievement: "20 座大满贯 · 8 次温网冠军", rarity: "legendary", number: "#001", serial: "ATP-2000-01", image: "", color: "#0d4f3c" },
    { id: "pc-atp-nadal", kind: "player", name: "Rafael Nadal", tour: "atp", ioc: "ESP", fullName: "Rafael Nadal", nationality: "Spain", born: "1986-06-03", hand: "L", height: "185", titles: 92, finals: 39, achievement: "22 座大满贯 · 14 次法网冠军", rarity: "legendary", number: "#002", serial: "ATP-2000-02", image: "", color: "#8a3b1e" },
    { id: "pc-atp-djokovic", kind: "player", name: "Novak Djokovic", tour: "atp", ioc: "SRB", fullName: "Novak Djokovic", nationality: "Serbia", born: "1987-05-22", hand: "R", height: "188", titles: 100, finals: 44, achievement: "24 座大满贯 · 最长世界第一", rarity: "legendary", number: "#003", serial: "ATP-2000-03", image: "", color: "#1f3b63" },
    { id: "pc-atp-murray", kind: "player", name: "Andy Murray", tour: "atp", ioc: "GBR", fullName: "Andy Murray", nationality: "United Kingdom", born: "1987-05-15", hand: "R", height: "191", titles: 46, finals: 25, achievement: "3 座大满贯 · 2 枚奥运金牌", rarity: "epic", number: "#010", serial: "ATP-2000-10", image: "", color: "#2f4858" },
    { id: "pc-atp-borg", kind: "player", name: "Bjorn Borg", tour: "atp", ioc: "SWE", fullName: "Bjorn Borg", nationality: "Sweden", born: "1956-06-06", hand: "R", height: "180", titles: 0, finals: 0, achievement: "6 座法网 · 5 连霸温网", rarity: "legendary", number: "#004", serial: "ATP-1970-04", image: "", color: "#3b3a56" },
    { id: "pc-wta-serena", kind: "player", name: "Serena Williams", tour: "wta", ioc: "USA", fullName: "Serena Williams", nationality: "United States", born: "1981-09-26", hand: "R", height: "175", titles: 67, finals: 24, achievement: "23 座大满贯 · 4 次奥运金牌", rarity: "legendary", number: "#101", serial: "WTA-2000-01", image: "", color: "#5b2a41" },
    { id: "pc-wta-henin", kind: "player", name: "Justine Henin", tour: "wta", ioc: "BEL", fullName: "Justine Henin", nationality: "Belgium", born: "1982-06-01", hand: "R", height: "167", titles: 0, finals: 0, achievement: "7 座大满贯 · 单反传奇", rarity: "epic", number: "#110", serial: "WTA-2000-10", image: "", color: "#6a4a2f" },
    { id: "pc-wta-clijsters", kind: "player", name: "Kim Clijsters", tour: "wta", ioc: "BEL", fullName: "Kim Clijsters", nationality: "Belgium", born: "1983-06-08", hand: "R", height: "175", titles: 0, finals: 0, achievement: "4 座大满贯 · 3 次美网", rarity: "epic", number: "#111", serial: "WTA-2000-11", image: "", color: "#31586a" }
  ];
  const BUILTIN_TOURNAMENT_CARDS = [
    { id: "tc-wimbledon", kind: "tournament", tournament: "Wimbledon", name: "温布尔登", city: "London", country: "United Kingdom", surface: "Grass", founded: 1877, venue: "All England Club", weeks: 2, info: "草地上最古老的大满贯，全白着装传统。", rarity: "epic", number: "TC-01", image: "", color: "#2f5d3a" },
    { id: "tc-roland-garros", kind: "tournament", tournament: "Roland-Garros", name: "法国网球公开赛", city: "Paris", country: "France", surface: "Clay", founded: 1891, venue: "Stade Roland-Garros", weeks: 2, info: "唯一的红土大满贯，慢速多拍拉锯。", rarity: "epic", number: "TC-02", image: "", color: "#8a3b1e" },
    { id: "tc-us-open", kind: "tournament", tournament: "US Open", name: "美国网球公开赛", city: "New York", country: "United States", surface: "Hard", founded: 1881, venue: "USTA Billie Jean King National Tennis Center", weeks: 2, info: "硬地大满贯，纽约夜色下的喧嚣。", rarity: "epic", number: "TC-03", image: "", color: "#1f3b63" },
    { id: "tc-australian-open", kind: "tournament", tournament: "Australian Open", name: "澳大利亚网球公开赛", city: "Melbourne", country: "Australia", surface: "Hard", founded: 1905, venue: "Melbourne Park", weeks: 2, info: "每年揭幕的大满贯，南半球盛夏硬地。", rarity: "epic", number: "TC-04", image: "", color: "#2b4f7a" }
  ];
  function allCards() {
    return catalog.cards.length ? catalog.cards : [...BUILTIN_PLAYER_CARDS, ...BUILTIN_TOURNAMENT_CARDS];
  }

  /* =============================================================
     每日 Quiz：题目生成
     -------------------------------------------------------------
     题目分「目录固定题」（data/collectibles.json 的 quiz 数组，可按日期排期，
     日期写 date: "YYYY-MM-DD" 则当天出现）与「数据自动题」（由赛果与赛事目录
     即时生成，按日期哈希取固定的一组五题）。同一日期永远得到同一组题。
     ============================================================= */
  function allToursData() {
    if (typeof window !== "undefined" && window.Platform && window.Platform.getTours) return window.Platform.getTours() || {};
    return {};
  }

    function quizTourFor(dateKey, explicit) {
    if (explicit === "atp" || explicit === "wta") return explicit;
    return hash32(`tour|${dateKey}`) % 2 === 0 ? "atp" : "wta";
  }

  function optionsWithAnswer(rng, correct, distractors) {
    const pool = [...new Set(distractors.map((d) => String(d || "")).filter((d) => d && d !== String(correct)))];
    const picked = shuffleWithRng(rng, pool).slice(0, 3);
    const opts = shuffleWithRng(rng, [String(correct), ...picked]);
    return { options: opts, answer: opts.indexOf(String(correct)) };
  }

  function quizQuestionKey(question) {
    return String(question || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, "").trim();
  }

  function buildDataQuestions(tour, rng, dateSeed) {
    const tours = allToursData();
    const data = tours[tour];
    if (!data) return [];
    const events = data.events || [];
    const players = data.players || [];
    const bySlam = (e) => e.slam === true;
    const slams = events.filter(bySlam);
    const located = events.filter((e) => e.lat !== null && e.lat !== undefined);
    const finals = events.filter((e) => e.champion && e.runner_up);
    const pool = [];
    const uniqueCities = [...new Set(events.filter((e) => e.city && e.country).map((e) => `${e.city}, ${e.country}`))];
    const uniqueScores = [...new Set(events.filter((e) => e.final_score).map((e) => String(e.final_score)))];
    const uniqueIocs = [...new Set(players.map((p) => p.ioc).filter(Boolean))];
    const uniqueBirthYears = [...new Set(players.map((p) => p.born && String(p.born).slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))];
    const sampleDistractors = (source, answer, count = 8) => {
      const found = new Set();
      for (let tries = 0; tries < count * 4 && found.size < count && source.length; tries += 1) {
        const value = source[Math.floor(rng() * source.length)];
        if (String(value) !== String(answer)) found.add(value);
      }
      return [...found];
    };

    const namesBySlam = (slamName) => {
      const list = players.filter((p) => p.titles > 0).slice(0, 60).map((p) => p.name);
      return list.length ? list : players.slice(0, 60).map((p) => p.name);
    };

    if (slams.length >= 8) {
      const e = slams[Math.floor(rng() * slams.length)];
      const answer = e.champion;
      const distractors = slams.filter((x) => x !== e && x.year !== e.year).map((x) => x.champion).concat(slams.filter((x) => x.year !== e.year).map((x) => x.runner_up));
      if (answer) {
        const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
        pool.push({
          id: `dq-slam-${e.id}`, type: "赛事", tour,
          question: `${e.year} 年 ${e.name} 男/女单冠军是谁？`,
          options, answer: idx,
          explain: `${e.year} 年 ${e.name} 冠军为 ${e.champion}，决赛以 ${e.final_score || "未收录比分"} 战胜 ${e.runner_up || "对手"}。`,
          dateSeed
        });
      }
    }
    if (finals.length >= 8) {
      const e = finals[Math.floor(rng() * finals.length)];
      const answer = `${e.champion} 胜 ${e.runner_up}`;
      const distractors = finals.filter((x) => x !== e).map((x) => `${x.runner_up} 胜 ${x.champion}`)
        .concat(finals.filter((x) => x !== e).map((x) => `${x.champion} 胜 ${x.runner_up}`));
      const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
      pool.push({
        id: `dq-final-${e.id}`, type: "比赛", tour,
        question: `${e.year} 年 ${e.name} 决赛的结果是？（${e.final_score || "比分未收录"}）`,
        options, answer: idx,
        explain: `${e.champion} 在${e.year} 年 ${e.name} 决赛以 ${e.final_score || "未收录比分"} 击败 ${e.runner_up}。`,
        dateSeed
      });
    }
    if (located.length >= 8) {
      const e = located[Math.floor(rng() * located.length)];
      const answer = `${e.city}, ${e.country}`;
      const distractors = located.filter((x) => x !== e && x.city !== e.city).map((x) => `${x.city}, ${x.country}`);
      const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
      pool.push({
        id: `dq-city-${e.id}`, type: "地理", tour,
        question: `${e.year} 年 ${e.name} 在哪座城市举办？`,
        options, answer: idx,
        explain: `${e.name} ${e.year} 年站在 ${e.city}, ${e.country}，场地为${surfaceZh(e.surface) || "未知"}。`,
        dateSeed
      });
    }
    if (located.length >= 8) {
      const e = located[Math.floor(rng() * located.length)];
      const answer = surfaceZh(e.surface) || "未知";
      const distractors = ["硬地", "红土", "草地", "地毯"];
      const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
      pool.push({
        id: `dq-surface-${e.id}`, type: "数据分析", tour,
        question: `${e.year} 年 ${e.name} 的比赛在哪种场地上进行？`,
        options, answer: idx,
        explain: `${e.name} ${e.year} 年在 ${e.city} 举办，场地类型为${surfaceZh(e.surface) || "未知"}（赛中记录）。`,
        dateSeed
      });
    }
    if (located.length >= 6) {
      const e = located[Math.floor(rng() * located.length)];
      const answer = levelZh(e.level);
      const distractors = ["大满贯", "ATP 1000", "ATP 500", "ATP 250", "年终总决赛", "团体赛", "旧分级 T1—T5"];
      const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors.filter((x) => x !== answer));
      pool.push({
        id: `dq-level-${e.id}`, type: "赛事", tour,
        question: `${e.year} 年 ${e.name} 属于哪个赛事级别？`,
        options, answer: idx,
        explain: `${e.name} ${e.year} 年在本站目录中归为「${levelZh(e.level)}」。级别规则见「数据切片」页的方法说明。`,
        dateSeed
      });
    }
    const big = finals.filter((e) => (e.level === "slam" || e.level === "m1000" || e.level === "w1000") && e.matches >= 40);
    if (big.length >= 6) {
      const e = big[Math.floor(rng() * big.length)];
      const answer = `${e.matches} 场`;
      const base = e.matches;
      const distractors = [...new Set([base - 4, base - 2, base + 2, base + 4, base + 6].filter((n) => n > 0).map((n) => `${n} 场`))];
      const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
      pool.push({
        id: `dq-count-${e.id}`, type: "数据分析", tour,
        question: `${e.year} 年 ${e.name} 一共收录了多少场单打比赛（不含弃权）？`,
        options, answer: idx,
        explain: `${e.name} ${e.year} 年共收录 ${e.matches} 场有效赛果，签表规模 ${e.draw}。`,
        dateSeed
      });
    }
    const slamEvents = slams.filter((e) => e.surface);
    if (slamEvents.length >= 4) {
      // 按“赛事名 + 场地”固定，避免每次抽到同一组
      const names = ["Australian Open", "Roland Garros", "Wimbledon", "US Open"].filter((n) => slamEvents.some((e) => e.name === n));
      if (names.length === 4) {
        const target = names[Math.floor(rng() * names.length)];
        const e = slamEvents.find((x) => x.name === target);
        const answer = surfaceZh(e.surface) || "未知";
        const { options, answer: idx } = optionsWithAnswer(rng, answer, ["硬地", "红土", "草地", "地毯"]);
        pool.push({
          id: `dq-slam-surface-${target}`, type: "网球历史", tour,
          question: `${target} 在资料库中使用的场地类型是？`,
          options, answer: idx,
          explain: `${target} 在本站赛事目录中的场地为${surfaceZh(e.surface)}。`,
          dateSeed
        });
      }
    }
    // 球员常识题：用球员表里的持拍手 / 国籍作为干扰项来源（只在有冠军记录的球员中抽）
    const champions = players.filter((p) => p.titles >= 3);
    if (champions.length >= 12) {
      const p = champions[Math.floor(rng() * champions.length)];
      const answer = p.ioc || "未知";
      const distractors = champions.filter((x) => x.ioc !== p.ioc).map((x) => x.ioc);
      const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
      if (options.length === 4) {
        pool.push({
          id: `dq-ioc-${p.id}`, type: "球员", tour,
          question: `${p.name} 的国籍（三字代码）是？`,
          options, answer: idx,
          explain: `${p.name} 的档案国籍为 ${p.ioc}（${p.born ? `${p.born.slice(0, 4)} 年生` : "出生年未收录"}）。`,
          dateSeed
        });
      }
      const p2 = champions[Math.floor(rng() * champions.length)];
      if (p2.ioc && p2.ioc !== p.ioc) {
        const answerName = p2.name;
        const distractors = champions.filter((x) => x.ioc === p2.ioc && x.name !== p2.name).map((x) => x.name);
        const named = champions.filter((x) => x.ioc !== p2.ioc).map((x) => x.name);
        const { options: o2, answer: idx2 } = optionsWithAnswer(rng, answerName, [...distractors, ...named]);
        if (o2.length === 4) {
          pool.push({
            id: `dq-name-${p2.id}`, type: "球员", tour,
            question: `哪位球员代表 ${p2.ioc} 参赛，并在本站档案中收获 ${fmt(p2.titles)} 个冠军？`,
            options: o2, answer: idx2,
            explain: `${p2.name} 的档案国籍为 ${p2.ioc}，本站统计的冠军数为 ${fmt(p2.titles)}。`,
            dateSeed
          });
        }
      }
    }
    // Populate a broad candidate pool from every available event and player.
    // The selector below still chooses only five distinct questions per day.
    for (const e of events) {
      if (!e || !e.name) continue;
      if (e.city && e.country) {
        const answer = `${e.city}, ${e.country}`;
        const distractors = sampleDistractors(uniqueCities, answer);
        const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
        if (options.length >= 2) pool.push({ id: `dq-extra-city-${e.id}`, type: "地理", tour, question: `${e.year} 年 ${e.name} 在哪座城市举办？`, options, answer: idx, explain: `${e.name} ${e.year} 年在 ${e.city}, ${e.country} 举办。`, dateSeed });
      }
      if (e.surface) {
        const answer = surfaceZh(e.surface) || "未知";
        const { options, answer: idx } = optionsWithAnswer(rng, answer, ["硬地", "红土", "草地", "地毯"]);
        pool.push({ id: `dq-extra-surface-${e.id}`, type: "场地", tour, question: `${e.year} 年 ${e.name} 使用哪种场地？`, options, answer: idx, explain: `${e.name} ${e.year} 年的场地是${answer}。`, dateSeed });
      }
      if (e.champion && e.runner_up) {
        const answer = `${e.champion} 胜 ${e.runner_up}`;
        const otherFinalists = finals.map((x) => `${x.champion} 胜 ${x.runner_up}`);
        const distractors = sampleDistractors(otherFinalists, answer);
        const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
        if (options.length >= 2) pool.push({ id: `dq-extra-final-${e.id}`, type: "比赛", tour, question: `${e.year} 年 ${e.name} 的冠军击败了谁？`, options, answer: idx, explain: `${e.champion} 在决赛中击败 ${e.runner_up}。`, dateSeed });
      }
      if (e.champion && e.final_score) {
        const answer = String(e.final_score);
        const distractors = sampleDistractors(uniqueScores, answer);
        const { options, answer: idx } = optionsWithAnswer(rng, answer, distractors);
        if (options.length >= 2) pool.push({ id: `dq-extra-score-${e.id}`, type: "比分", tour, question: `${e.year} 年 ${e.name} 决赛的比分是什么？`, options, answer: idx, explain: `${e.champion} 击败 ${e.runner_up || "对手"}，决赛比分为 ${answer}。`, dateSeed });
      }
    }
    for (const p of players) {
      if (!p || !p.name) continue;
      if (p.ioc) {
        const answer = String(p.ioc);
        const { options, answer: idx } = optionsWithAnswer(rng, answer, sampleDistractors(uniqueIocs, answer));
        if (options.length >= 2) pool.push({ id: `dq-extra-player-ioc-${p.id}`, type: "球员", tour, question: `${p.name} 的国籍代码是什么？`, options, answer: idx, explain: `${p.name} 的档案国籍代码为 ${answer}。`, dateSeed });
      }
      if (p.hand === "L" || p.hand === "R") {
        const answer = p.hand === "L" ? "左手" : "右手";
        const { options, answer: idx } = optionsWithAnswer(rng, answer, ["左手", "右手"]);
        pool.push({ id: `dq-extra-player-hand-${p.id}`, type: "球员", tour, question: `${p.name} 使用哪只手持拍？`, options, answer: idx, explain: `${p.name} 在球员档案中登记为${answer}持拍。`, dateSeed });
      }
      if (p.born && /^\d{4}/.test(p.born)) {
        const answer = String(p.born).slice(0, 4);
        const years = sampleDistractors(uniqueBirthYears, answer);
        const { options, answer: idx } = optionsWithAnswer(rng, answer, years);
        if (options.length >= 2) pool.push({ id: `dq-extra-player-born-${p.id}`, type: "球员", tour, question: `${p.name} 出生于哪一年？`, options, answer: idx, explain: `${p.name} 的出生年份为 ${answer} 年。`, dateSeed });
      }
    }
    return pool;
  }

  function buildQuizForDate(dateKey, explicitTour) {
    const rng = seededRandom(hash32(`quiz|${data.meta.quizSeed || "default"}|${dateKey}`));
    const tour = quizTourFor(dateKey, explicitTour);
    const catalogQ = catalog.quiz.filter((q) => q && q.question && Array.isArray(q.options) && Number.isInteger(q.answer));
    const dated = catalogQ.filter((q) => q.date === dateKey);
    const free = catalogQ.filter((q) => !q.date);
    const picked = [];
    const masteredQuestions = new Set();
    for (const history of Object.values(data.quiz || {})) {
      if (!history || !Array.isArray(history.questions) || !Array.isArray(history.answers)) continue;
      history.questions.forEach((q, index) => {
        if (!q || history.answers[index] === null || history.answers[index] === undefined) return;
        if (Number(history.answers[index]) !== Number(q.answer)) return;
        if (q.id) masteredQuestions.add(`id:${q.id}`);
        masteredQuestions.add(`text:${quizQuestionKey(q.question)}`);
      });
    }
    // 1) 优先使用为这一天排期的题目
    const seenQuestions = new Set();
    const addUnique = (q) => {
      const key = quizQuestionKey(q.question);
      if (!key || seenQuestions.has(key) || (q.id && seenQuestions.has(`id:${q.id}`)) || masteredQuestions.has(`text:${key}`) || (q.id && masteredQuestions.has(`id:${q.id}`))) return false;
      seenQuestions.add(key);
      if (q.id) seenQuestions.add(`id:${q.id}`);
      picked.push(q);
      return true;
    };
    for (const q of dated) {
      if (picked.length >= QUESTIONS_PER_DAY) break;
      addUnique({ ...q, tour, dateSeed: true, catalog: true });
    }
    // 2) 目录固定题 + 数据自动题混合：先按类别去重挑，保证五个类别尽量都出现
    const pool = buildDataQuestions(tour, rng, dateKey);
    const fill = (list) => {
      const shuffled = shuffleWithRng(rng, list);
      const usedTypes = new Set(picked.map((q) => q.type));
      for (const q of shuffled) {
        if (picked.length >= QUESTIONS_PER_DAY) break;
        if (!usedTypes.has(q.type) && addUnique(q)) usedTypes.add(q.type);
      }
      for (const q of shuffled) {
        if (picked.length >= QUESTIONS_PER_DAY) break;
        if (!picked.includes(q)) addUnique(q);
      }
    };
    // 数据题与目录固定题各取一部分：先保证目录题（历史/常识）有位置，但不超过 3 题，其余交给数据题
    const catalogCandidates = shuffleWithRng(rng, free).map((q) => ({ ...q, tour, dateSeed: true, catalog: true }));
    let catalogTaken = 0;
    const seenTypes = new Set(picked.map((q) => q.type));
    for (const q of catalogCandidates) {
      if (catalogTaken >= Math.max(0, Math.min(3, QUESTIONS_PER_DAY - picked.length))) break;
      if (!seenTypes.has(q.type) && addUnique(q)) {
        catalogTaken += 1;
        seenTypes.add(q.type);
      }
    }
    if (picked.length < QUESTIONS_PER_DAY) {
      if (!pool.length) {
        // 数据还没载入：先用剩余目录题补足，之后再补数据题
        fill(shuffleWithRng(rng, free).map((q) => ({ ...q, tour, dateSeed: true, catalog: true })));
        if (picked.length < QUESTIONS_PER_DAY) return null;
      } else {
        fill(pool);
      }
    }
    // 均衡正确选项位置：五题中 A/B/C/D 各至少出现一次，剩余一题随机。
    const answerSlots = shuffleWithRng(rng, [0, 1, 2, 3, Math.floor(rng() * 4)]);
    return picked.slice(0, QUESTIONS_PER_DAY).map((q, index) => {
      const originalOptions = q.options.map(String);
      const correct = originalOptions[Number(q.answer)];
      const distractors = shuffleWithRng(rng, originalOptions.filter((_, i) => i !== Number(q.answer)));
      const slot = answerSlots[index] % originalOptions.length;
      const options = [...distractors];
      options.splice(slot, 0, correct);
      return {
        index,
        id: q.id || `q-${dateKey}-${index}`,
        type: q.type || "网球",
        question: q.question,
        options,
        answer: slot,
        explain: q.explain || "",
        hint: q.hint || q.explain || ""
      };
    });
  }

  function getTodayQuizState() {
    const dateKey = localDateKey();
    const saved = data.quiz[dateKey] || null;
    const questions = saved && Array.isArray(saved.questions) && saved.questions.length === QUESTIONS_PER_DAY
      ? saved.questions : buildQuizForDate(dateKey, saved && saved.tour);
    return { dateKey, saved, questions };
  }

  /** 取得当日题目：若挑战已开始（entry 存在且带快照），始终使用快照，避免数据载入前后题目漂移 */
  function quizQuestionsForEntry(entry) {
    if (entry && Array.isArray(entry.questions) && entry.questions.length === QUESTIONS_PER_DAY) return entry.questions;
    return buildQuizForDate(entry ? entry.date : localDateKey(), entry ? entry.tour : undefined);
  }

  function createOrResumeTodayQuiz() {
    const dateKey = localDateKey();
    let entry = data.quiz[dateKey];
    if (!entry) {
      const tour = quizTourFor(dateKey);
      const questions = buildQuizForDate(dateKey, tour);
      if (!questions || questions.length < QUESTIONS_PER_DAY) return { ok: false, message: "题库还在载入，请稍候再试" };
      entry = data.quiz[dateKey] = {
        date: dateKey, tour, index: 0, answers: questions.map(() => null), hintsUsed: questions.map(() => false),
        total: questions.length, finished: false,
        questions: questions.map((q) => ({ id: q.id, type: q.type, question: q.question, options: q.options, answer: q.answer, explain: q.explain, hint: q.hint }))
      };
      save();
    }
    return { ok: true, entry, questions: quizQuestionsForEntry(entry) };
  }

  function submitAnswer(questionIndex, optionIndex) {
    const dateKey = localDateKey();
    const entry = data.quiz[dateKey];
    if (!entry) return { ok: false, message: "请先开始今日挑战" };
    if (entry.finished) return { ok: false, message: "今日挑战已完成" };
    if (data.meta.playsByDay[dateKey] && data.meta.playsByDay[dateKey] >= MAX_PLAYS_PER_DAY) return { ok: false, message: "今日正式挑战次数已用完" };
    if (questionIndex !== entry.index) return { ok: false, message: "题目顺序已过期，请刷新" };
    if (entry.answers[questionIndex] !== null && entry.answers[questionIndex] !== undefined) return { ok: false, message: "这道题已经作答" };
    // 以开始时保存的题目快照为准（数据就绪前后题目不会变化）
    const questions = quizQuestionsForEntry(entry);
    const q = questions[questionIndex];
    if (!q) return { ok: false, message: "题目不存在" };
    entry.answers[questionIndex] = Number(optionIndex);
    data.progress.answered += 1;
    const baseEarned = Number(entry.earned) || 0; // 本日已累计获得（逐题入账）
    let gained = 0;
    if (Number(optionIndex) === q.answer) {
      data.progress.correct += 1;
      gained += entry.hintsUsed?.[questionIndex] ? POINTS.hintedCorrect : POINTS.correct;
    }
    entry.index = Math.min(questionIndex + 1, questions.length);
    let bonus = 0;
    let finished = false;
    if (entry.index >= questions.length) {
      finished = true;
      entry.finished = true;
      const correctCount = entry.answers.reduce((sum, a, i) => sum + (a === questions[i].answer ? 1 : 0), 0);
      // 额外奖励只给五题全部答对的挑战，不因单纯完成五题而发放。
      bonus = correctCount === QUESTIONS_PER_DAY ? POINTS.completeBonus : 0;
      gained += bonus;
      entry.correctCount = correctCount;
      data.meta.playsByDay[dateKey] = (data.meta.playsByDay[dateKey] || 0) + 1;
      if (correctCount === questions.length) data.progress.perfectDays += 1;
    }
    // 积分入账：单题 +20（看提示 +15）/ 五题全对奖励 +20 / 当日最高 120
    const todayEarned = entriesForDay(dateKey).reduce((sum, l) => sum + (l.delta > 0 ? l.delta : 0), 0);
    const room = Math.max(0, POINTS.dailyCap - todayEarned);
    const credited = Math.min(gained, room);
    if (credited > 0) addLedger(credited, finished ? `每日挑战完成（${entry.correctCount} 题正确）` : "每日挑战答对一题", dateKey);
    entry.earned = baseEarned + credited;
    if (finished) {
      entry.pointsGained = entry.earned;
      data.progress.firstQuizDone = true;
    }
    afterChange(finished ? `挑战完成！答对 ${entry.correctCount} / ${entry.total} 题` : "");
    return { ok: true, correct: Number(optionIndex) === q.answer, answer: q.answer, explain: q.explain, finished, credited, bonus, correctCount: entry.correctCount, gained: entry.earned };
  }

  function entriesForDay(dateKey) {
    const day = new Date(`${dateKey}T00:00:00`);
    const start = day.getTime();
    const end = start + 24 * 3600 * 1000;
    return data.points.ledger.filter((l) => l.at >= start && l.at < end);
  }

  function quizHistory() {
    return Object.keys(data.quiz).sort().reverse().map((k) => data.quiz[k]);
  }

  /* =============================================================
     渲染：My Tennis
     ============================================================= */
  function buildPlayerIndex(tour) {
    const all = allToursData();
    const map = new Map();
    for (const t of ["atp", "wta"]) {
      const p = all[t]?.players || [];
      const m = all[t]?.matches || [];
      for (const x of p) map.set(`${t}|${x.id}`, x);
      // 赛果里的姓名/国籍兜底
      if (!m.length) continue;
      for (const r of m) {
        if (!map.has(`${t}|${r.w}`)) map.set(`${t}|${r.w}`, { id: r.w, name: r.wn, ioc: r.wioc, hand: "", height: "", born: "", titles: 0, finals: 0, _fallback: true });
        if (!map.has(`${t}|${r.l}`)) map.set(`${t}|${r.l}`, { id: r.l, name: r.ln, ioc: r.lioc, hand: "", height: "", born: "", titles: 0, finals: 0, _fallback: true });
      }
    }
    return map;
  }

  function matchIndexFor(tour) {
    const m = allToursData()[tour]?.matches || [];
    const map = new Map();
    for (const r of m) map.set(matchKeyOf(r), r);
    return map;
  }

  function eventIndexFor(tour) {
    const map = new Map();
    for (const e of allToursData()[tour]?.events || []) map.set(e.id, e);
    return map;
  }

  function playerPhoto(profile) {
    if (profile && profile.photo) return profile.photo;
    return "";
  }
  function avatarOf(name, ioc, big = false) {
    return `<span class="pt-avatar${big ? " is-big" : ""}"><b>${escHtml((name || "?").split(" ").map((x) => x[0]).slice(0, 2).join("").toUpperCase())}</b><i>${escHtml(ioc || "")}</i></span>`;
  }

  function renderMyTennis() {
    // 各区块通过具体 id 访问（profileCard / favList / myCards …）；只有页面节存在时才渲染
    if (!Q(".page-mytennis") && !$("profileCard")) return;
    const profile = $("profileCard");
    if (profile) {
      const counts = favCounts();
      const ach = achievementStatus();
      const unlocked = ach.filter((a) => a.unlocked).length;
      const cardsOwned = data.cards.length;
      const cardsCatalog = allCards();
      const playerCardTotal = cardsCatalog.filter((c) => c.kind === "player").length;
      const tournamentCardTotal = cardsCatalog.filter((c) => c.kind === "tournament").length;
      const ownedPlayerCards = data.cards.filter((c) => cardCatalogEntry(c.id)?.kind === "player").length;
      const ownedTournamentCards = data.cards.filter((c) => cardCatalogEntry(c.id)?.kind === "tournament").length;
      profile.innerHTML = `
        <div class="profile-head">
          <div class="profile-identity">
            <p class="eyebrow">个人档案</p>
            <p class="profile-meta">${unlocked}/${ACHIEVEMENTS.length} 枚成就 · 已兑换 ${cardsOwned} 张卡片</p>
          </div>
          <div class="profile-points" aria-live="polite">
            <span>积分余额</span>
            <strong id="profileBalance">${fmt(data.points.balance)}</strong>
            <small>积分 · 每日答题最多可得 120 分</small>
          </div>
        </div>
        <div class="profile-stats">
          <div><strong>${fmt(counts.players)}</strong><span>收藏球员</span></div>
          <div><strong>${fmt(counts.matches)}</strong><span>收藏比赛</span></div>
          <div><strong>${fmt(counts.events + counts.tournaments)}</strong><span>收藏赛事</span></div>
          <div><strong>${fmt(ownedPlayerCards)}/${fmt(playerCardTotal)}</strong><span>球员卡</span></div>
          <div><strong>${fmt(ownedTournamentCards)}/${fmt(tournamentCardTotal)}</strong><span>赛事卡</span></div>
          <div><strong>${fmt(unlocked)}/${fmt(ACHIEVEMENTS.length)}</strong><span>成就徽章</span></div>
        </div>`;
    }
    renderBadges();
    renderFavTab("players");
    renderMyCards();
    renderLedger();
  }

  function renderBadges() {
    const box = $("achievementList");
    if (!box) return;
    const list = achievementStatus();
    box.innerHTML = list.map((a) => {
      const pct = a.progress !== undefined && a.goal ? Math.min(100, Math.round((a.progress / a.progressMax || 0) * 100)) : 0;
      return `<div class="ach-card${a.unlocked ? " is-unlocked" : ""}">
        <span class="ach-icon" aria-hidden="true">${a.icon}</span>
        <div class="ach-body">
          <strong>${escHtml(a.name)}</strong>
          <small>${escHtml(a.desc)}${a.unlocked ? ` · ${new Date(data.achievements.find((x) => x.id === a.id)?.at || 0).toLocaleDateString("zh-CN")} 解锁` : ""}</small>
        </div>
        <span class="ach-state">${a.unlocked ? "已解锁" : "未解锁"}</span>
      </div>`;
    }).join("");
  }

  function renderFavTab(kind) {
    const list = $("favList");
    if (!list) return;
    // 优先使用调用方指定的类别；否则读取当前激活的 tab
    const requested = ["players", "matches", "tournaments"].includes(kind) ? kind : "";
    const activeTab = Q("[data-pt-tab].is-active");
    const tab = requested || (activeTab ? activeTab.dataset.ptTab : "players");
    const query = ($("favSearch")?.value || "").trim().toLowerCase();
    const counts = favCounts();
    QA("[data-pt-tab]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.ptTab === tab);
      b.setAttribute("aria-selected", String(b.dataset.ptTab === tab));
    });
    const emptyState = (text) => `<p class="fav-empty">${text}</p>`;
    let rows = "";
    if (tab === "players") {
      if (!counts.players) { list.innerHTML = emptyState("还没有收藏任何球员。进入「关系网络」，点击球员节点或球员档案里的 ☆ 即可收藏。"); return; }
      let items = [...data.favs.players].sort((a, b) => b.addedAt - a.addedAt);
      const idx = buildPlayerIndex();
      if (query) items = items.filter((p) => (p.name || "").toLowerCase().includes(query) || (p.ioc || "").toLowerCase().includes(query));
      rows = items.map((p) => {
        const full = idx.get(`atp|${p.id}`) || idx.get(`wta|${p.id}`) || {};
        const ioc = p.ioc || full.ioc || "";
        return `<article class="fav-item">
          ${avatarOf(p.name || full.name, ioc)}
          <div class="fav-main">
            <strong>${escHtml(p.name || full.name || "球员 " + p.id)}</strong>
            <small>${escHtml(ioc || "国籍未知")}${full.hand ? ` · ${full.hand === "L" ? "左手" : "右手"}持拍` : ""}${full.born ? ` · ${String(full.born).slice(0, 4)} 年生` : ""}${full.titles ? ` · 冠军 ${fmt(full.titles)}` : ""}</small>
            <small>收藏于 ${new Date(p.addedAt).toLocaleDateString("zh-CN")}</small>
          </div>
          <div class="fav-actions">
            <button type="button" class="mini-btn" data-pt-open-player="${escHtml(p.id)}">查看详情</button>
            <button type="button" class="mini-btn ghost" data-pt-unfav="player" data-pt-id="${escHtml(p.id)}">取消收藏</button>
          </div>
        </article>`;
      }).join("") || emptyState("没有符合搜索条件的球员。");
    } else if (tab === "matches") {
      if (!counts.matches) { list.innerHTML = emptyState("还没有收藏比赛。在球员档案的「最近赛果」、关系网络的边提示或城市面板里点击 ☆ 即可收藏。"); return; }
      let items = [...data.favs.matches].sort((a, b) => b.addedAt - a.addedAt);
      if (query) items = items.filter((f) => (f.id || "").toLowerCase().includes(query));
      rows = items.map((f) => {
        const m = matchIndexFor("atp").get(f.id) || matchIndexFor("wta").get(f.id);
        if (!m) return `<article class="fav-item"><div class="fav-main"><strong>未收录的比赛</strong><small>${escHtml(f.id)}</small></div><div class="fav-actions"><button type="button" class="mini-btn ghost" data-pt-unfav="match" data-pt-id="${escHtml(f.id)}">取消收藏</button></div></article>`;
        return `<article class="fav-item">
          <div class="fav-main">
            <strong>${escHtml(m.wn)} 胜 ${escHtml(m.ln)}</strong>
            <small>${escHtml(m.name)} · ${escHtml(m.date.slice(0, 4))}-${escHtml(m.date.slice(4, 6))}-${escHtml(m.date.slice(6, 8))} · ${escHtml(roundZh(m.round))} · ${escHtml(surfaceZh(m.surface) || "场地未知")}</small>
            <small>${escHtml(m.score || "比分未收录")} · ${escHtml(levelZh(m.level))}</small>
          </div>
          <div class="fav-actions">
            <button type="button" class="mini-btn" data-pt-open-match="${escHtml(f.id)}">查看详情</button>
            <button type="button" class="mini-btn ghost" data-pt-unfav="match" data-pt-id="${escHtml(f.id)}">取消收藏</button>
          </div>
        </article>`;
      }).join("") || emptyState("没有符合搜索条件的比赛。");
    } else {
      if (!counts.events && !counts.tournaments) { list.innerHTML = emptyState("还没有收藏赛事。进入「世界地图」点击城市选择赛事，或点击赛事系列旁的 ☆ 即可收藏。"); return; }
      let eventItems = [...data.favs.events].sort((a, b) => b.addedAt - a.addedAt);
      const tournamentItems = [...data.favs.tournaments].sort((a, b) => b.addedAt - a.addedAt);
      if (query) {
        eventItems = eventItems.filter((e) => (e.name || "").toLowerCase().includes(query));
      }
      const eventRows = eventItems.map((f) => {
        const e = (f.tour === "wta" ? eventIndexFor("wta") : eventIndexFor("atp")).get(f.id) || eventIndexFor(f.tour === "wta" ? "atp" : "wta").get(f.id);
        if (!e) {
          // 对应的巡回赛数据尚未载入（或赛事不在目录中）：仍保留条目，方便取消收藏
          return `<article class="fav-item">
            <div class="fav-main">
              <strong>${escHtml(f.name || "赛事")}${f.year ? ` ${escHtml(f.year)}` : ""}</strong>
              <small>${f.tour === "wta" ? "WTA" : "ATP"} · 赛事数据未载入或不在目录中 · 收藏于 ${new Date(f.addedAt).toLocaleDateString("zh-CN")}</small>
            </div>
            <div class="fav-actions">
              <button type="button" class="mini-btn" data-pt-open-event="${escHtml(f.id)}" data-pt-tour="${escHtml(f.tour || (f.id.startsWith("wta:") ? "wta" : "atp"))}">查看详情</button>
              <button type="button" class="mini-btn ghost" data-pt-unfav="event" data-pt-id="${escHtml(f.id)}">取消收藏</button>
            </div>
          </article>`;
        }
        return `<article class="fav-item">
          <div class="fav-main">
            <strong>${escHtml(e.name)} ${escHtml(e.year)}</strong>
            <small>${escHtml(e.city || "未定位")}${e.country ? `, ${escHtml(e.country)}` : ""} · ${escHtml(levelZh(e.level))} · ${escHtml(surfaceZh(e.surface) || "场地未知")} · ${fmt(e.matches)} 场</small>
            <small>${e.champion ? `冠军 ${escHtml(e.champion)}${e.final_score ? `（${escHtml(e.final_score)}）` : ""}` : "未收录决赛记录"} · 收藏于 ${new Date(f.addedAt).toLocaleDateString("zh-CN")}</small>
          </div>
          <div class="fav-actions">
            <button type="button" class="mini-btn" data-pt-open-event="${escHtml(f.id)}" data-pt-tour="${escHtml(e.id.startsWith("wta:") ? "wta" : "atp")}">查看详情</button>
            <button type="button" class="mini-btn ghost" data-pt-unfav="event" data-pt-id="${escHtml(f.id)}">取消收藏</button>
          </div>
        </article>`;
      }).join("");
      const tournamentRows = tournamentItems.filter((t) => !query || (t.name || "").toLowerCase().includes(query)).map((t) => {
        const website = window.getTournamentWebsite?.(t.name || t.tag, t.tour);
        return `\n        <article class="fav-item fav-series">
          <div class="fav-main">
            <strong>${escHtml(t.name || t.tag)} <span class="series-tag">赛事系列</span></strong>
            <small>${escHtml(t.tour.toUpperCase())} · 收藏于 ${new Date(t.addedAt).toLocaleDateString("zh-CN")}</small>
          </div>
          <div class="fav-actions">
            ${website ? `<a class="mini-btn" href="${escHtml(website.url)}" target="_blank" rel="noopener noreferrer" title="${escHtml(website.name || "巡回赛官方网站")}">官方网站 ↗</a>` : ""}
            <button type="button" class="mini-btn ghost" data-pt-unfav="tournament" data-pt-id="${escHtml(t.id)}">取消收藏</button>
          </div>
        </article>`;
      }).join("");
      rows = (tournamentRows + eventRows) || emptyState("没有符合搜索条件的赛事。");
    }
    list.innerHTML = rows;
    bindFavActions(list);
  }

  function bindFavActions(list) {
    list.querySelectorAll("[data-pt-unfav]").forEach((btn) => btn.addEventListener("click", () => {
      toggleFav(btn.dataset.ptUnfav, btn.dataset.ptId, {});
      renderPlatform();
    }));
    list.querySelectorAll("[data-pt-open-player]").forEach((btn) => btn.addEventListener("click", () => openPlayerDetail(btn.dataset.ptOpenPlayer)));
    list.querySelectorAll("[data-pt-open-match]").forEach((btn) => btn.addEventListener("click", () => openMatchDetail(btn.dataset.ptOpenMatch)));
    list.querySelectorAll("[data-pt-open-event]").forEach((btn) => btn.addEventListener("click", () => openEventDetail(btn.dataset.ptOpenEvent, btn.dataset.ptTour)));
  }

  function renderMyCards() {
    const box = $("myCards");
    if (!box) return;
    if (!data.cards.length) {
      box.innerHTML = '<p class="fav-empty">还没有卡片。去 <a href="?page=store" data-page-link="store">积分商店</a> 用答题积分兑换第一张收藏卡。</p>';
      refreshPageLinks();
      return;
    }
    const cards = data.cards.map((c) => ({ owned: c, card: cardCatalogEntry(c.id) })).filter((x) => x.card);
    box.innerHTML = `<div class="card-grid">${cards.map(({ owned, card }) => cardMarkup(card, { owned: true, ownedAt: owned.at, compact: true })).join("")}</div>`;
    bindCardActions(box);
  }

  function renderLedger() {
    const box = $("pointLedger");
    if (!box) return;
    const list = [...data.points.ledger].sort((a, b) => b.at - a.at).slice(0, 30);
    if (!list.length) { box.innerHTML = '<p class="fav-empty">还没有积分流水。完成每日答题即可获得积分。</p>'; return; }
    box.innerHTML = `<ul class="ledger">${list.map((l) => `<li><span class="ledger-delta${l.delta >= 0 ? " is-plus" : " is-minus"}">${l.delta >= 0 ? "+" : ""}${fmt(l.delta)}</span><span class="ledger-reason">${escHtml(l.reason || "")}</span><span class="ledger-time">${new Date(l.at).toLocaleDateString("zh-CN")}</span></li>`).join("")}</ul>`;
  }

  /* ------------------------------ 详情跳转 ------------------------------ */
  function openPlayerDetail(playerId) {
    const tours = allToursData();
    let tour = tours.atp?.players?.some((p) => p.id === playerId) ? "atp" : "wta";
    if (!tours[tour]?.players?.some((p) => p.id === playerId)) {
      tour = Object.entries(tours).find(([, d]) => d?.matches?.some((m) => m.w === playerId || m.l === playerId))?.[0] || tour;
    }
    if (PLATFORM().openPlayer) { PLATFORM().openPlayer(tour, playerId); return; }
    showToast("数据尚未载入，请稍候。", "warn");
  }
  function openMatchDetail(matchId) {
    const tours = allToursData();
    const tour = matchIndexFor("atp").has(matchId) ? "atp" : (matchIndexFor("wta").has(matchId) ? "wta" : "atp");
    if (PLATFORM().openMatch) { PLATFORM().openMatch(tour, matchId); return; }
    showToast("数据尚未载入，请稍候。", "warn");
  }
  function openEventDetail(eventId, tour) {
    const t = eventId.startsWith("wta:") ? "wta" : (tour === "wta" ? "wta" : "atp");
    if (PLATFORM().openEvent) { PLATFORM().openEvent(t, eventId); return; }
    showToast("数据尚未载入，请稍候。", "warn");
  }

  /* =============================================================
     渲染：Daily Quiz
     ============================================================= */
  function renderQuiz() {
    // 用局部名构建面板，避免遮蔽模块级的 root（DOM 根）
    const panel = $("quizRoot");
    if (!panel) return;
    const dateKey = localDateKey();
    const entry = data.quiz[dateKey];
    if (!entry) {
      const questions = buildQuizForDate(dateKey);
      const ready = questions && questions.length >= QUESTIONS_PER_DAY;
      panel.innerHTML = `
        <section class="quiz-intro card-surface">
          <p class="eyebrow">每日答题 / ${escHtml(dateKey)}</p>
          <h2>每日五题</h2>
          <p class="quiz-lead">每天五道网球知识题：球员、比赛、赛事、网球历史与数据分析。题目由本站 ATP / WTA 数据自动生成，并按日期固定——今天无论刷新多少次都是同一组题。</p>
          <ul class="quiz-rules">
            <li><b>+20</b> 每答对一题</li>
            <li><b>+20</b> 五题全部答对奖励</li>
            <li><b>120</b> 每日最高积分</li>
            <li><b>0</b> 答错不扣分</li>
          </ul>
          <div class="quiz-start-row">
            <button type="button" class="primary-btn" id="quizStart" ${ready ? "" : "disabled"}>开始今日挑战</button>
            <span class="quiz-status">${ready ? `今日题目已就绪 · ${quizTourFor(dateKey).toUpperCase()} 数据` : "正在从本地数据生成题目…"}</span>
          </div>
          ${quizHistoryBlock()}
        </section>`;
      $("quizStart")?.addEventListener("click", () => { const res = createOrResumeTodayQuiz(); if (!res.ok) { showToast(res.message, "warn"); return; } renderPlatform(); });
      return;
    }
    const questions = quizQuestionsForEntry(entry);
    if (!questions || questions.length < QUESTIONS_PER_DAY) {
      panel.innerHTML = '<p class="placeholder">题目数据尚未载入，请稍候…</p>';
      return;
    }
    const answered = entry.answers.filter((a) => a !== null && a !== undefined).length;
    const correct = entry.answers.reduce((sum, a, i) => sum + (a === questions[i].answer ? 1 : 0), 0);
    // entry.earned 是实际入账金额，包含看提示后的折扣；不要用答对数估算，
    // 否则刷新或旧数据缺字段时会把提示题按 20 分显示。
    const earnedToday = Number.isFinite(Number(entry.earned)) ? Number(entry.earned) : 0;
    const progressLabel = entry.finished
      ? `已答 ${answered} / ${questions.length} 题`
      : `已答 ${answered} / ${questions.length} 题 · 当前第 ${entry.index + 1} 题`;
    const progressBar = `<div class="quiz-progress"><span>${progressLabel}</span><div class="quiz-progress-track"><span style="width:${(answered / questions.length * 100).toFixed(0)}%"></span></div><span>已得 <b>${fmt(earnedToday)}</b> 分</span></div>`;
    if (entry.finished) {
      panel.innerHTML = `
        <section class="quiz-result card-surface">
          ${progressBar}
          <p class="eyebrow">每日答题 / ${escHtml(dateKey)} · 结果</p>
          <h2>今日挑战完成</h2>
          <div class="result-headline">
            <div class="result-score"><strong>${entry.correctCount ?? correct}</strong><span>/ ${questions.length} 题答对</span></div>
            <div class="result-points"><span>本日获得</span><strong>+${fmt(entry.pointsGained ?? (correct * POINTS.correct + (correct === questions.length ? POINTS.completeBonus : 0)))}</strong><small>积分已同步到个人主页</small></div>
          </div>
          <div class="quiz-review">${questions.map((q, i) => reviewBlock(q, i, entry.answers[i])).join("")}</div>
          <div class="quiz-actions">
            <a class="primary-btn" href="?page=mytennis" data-page-link="mytennis">查看我的档案</a>
            <a class="ghost-btn" href="?page=store" data-page-link="store">去积分商店</a>
          </div>
          <p class="quiz-note">每日挑战每天只能完成一次，达成后不可重复领取积分；明天（${nextDateKey()}）将开放新一轮题目。</p>
        </section>`;
      refreshPageLinks();
      return;
    }
    const current = questions[entry.index];
    entry.hintsUsed ||= [];
    const prev = entry.answers.map((a, i) => (a !== null && a !== undefined ? reviewBlock(questions[i], i, a) : "")).join("");
    panel.innerHTML = `
      <section class="quiz-play card-surface">
        ${progressBar}
        <p class="eyebrow">第 ${entry.index + 1} 题 · ${escHtml(current.type)}</p>
        <h2 class="quiz-question">${escHtml(current.question)}</h2>
        <details class="quiz-hint-box" id="quizHint"><summary>查看提示（本题答对得 15 积分）</summary><p>${escHtml(current.hint || current.explain || "请回忆题目涉及的网球知识。")}</p></details>
        <div class="quiz-options" role="radiogroup" aria-label="选择答案">
          ${current.options.map((opt, i) => `<button type="button" class="quiz-option" data-quiz-opt="${i}"><span>${String.fromCharCode(65 + i)}</span>${escHtml(opt)}</button>`).join("")}
        </div>
        <p class="quiz-hint">答对得 20 分；查看提示后答对得 15 分。五题全部答对额外 +20 分；答错不扣分。</p>
        ${entry.index > 0 ? `<div class="quiz-review">${prev}</div>` : ""}
      </section>`;
    panel.querySelector("#quizHint")?.addEventListener("toggle", (event) => {
      if (event.currentTarget.open && !entry.hintsUsed[entry.index]) {
        entry.hintsUsed[entry.index] = true;
        save();
      }
    });
    panel.querySelectorAll("[data-quiz-opt]").forEach((btn) => btn.addEventListener("click", () => {
      const res = submitAnswer(entry.index, Number(btn.dataset.quizOpt));
      if (!res.ok) { showToast(res.message, "warn"); renderPlatform(); return; }
      renderPlatform();
    }));
  }

  function reviewBlock(q, index, given) {
    const ok = given === q.answer;
    return `<div class="quiz-review-item ${ok ? "is-right" : "is-wrong"}">
      <details ${index === undefined ? "" : ""}>
        <summary><span class="quiz-badge">${ok ? "✓" : "✗"}</span><span>第 ${index + 1} 题 · ${escHtml(q.question)}</span></summary>
        <p>你的答案：<b>${escHtml(q.options[given] ?? "未作答")}</b> ${ok ? "" : `· 正确答案：<b>${escHtml(q.options[q.answer])}</b>`}</p>
        <p class="quiz-explain">${escHtml(q.explain || "")}</p>
      </details>
    </div>`;
  }

  function nextDateKey() {
    const d = new Date(); d.setDate(d.getDate() + 1);
    return localDateKey(d);
  }
  function quizHistoryBlock() {
    const history = quizHistory();
    if (!history.length) return "";
    return `<div class="quiz-history"><h3>历史记录</h3><ul>${history.slice(0, 14).map((h) => `<li><span>${escHtml(h.date)}</span><span>${h.finished ? `${h.correctCount ?? 0}/${h.total ?? QUESTIONS_PER_DAY} · +${fmt(h.pointsGained ?? 0)}` : "进行中"}</span></li>`).join("")}</ul></div>`;
  }

  /* =============================================================
     渲染：Tennis Store
     ============================================================= */
  function cardMarkup(card, { owned = false, ownedAt = 0, compact = false } = {}) {
    const rare = RARITY[card.rarity] || RARITY.common;
    const price = cardPrice(card);
    const isTournament = card.kind === "tournament";
    const playerCard = card.kind !== "tournament";
    const photoName = cardNameOf(card).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const photo = card.image || (playerCard ? `./images/players/${photoName}.jpg` : "");
    const tournamentPhotos = { "tc-wimbledon": "温网.png", "tc-roland-garros": "法网.png", "tc-us-open": "美网.png", "tc-australian-open": "澳网.png" };
    const tournamentImage = tournamentPhotos[card.id] ? `./赛事卡图片/${tournamentPhotos[card.id]}` : photo;
    const displayPhoto = playerCard ? photo : tournamentImage;
    const img = displayPhoto ? `<img src="${escHtml(displayPhoto)}" alt="${escHtml(cardNameOf(card))}" onerror="this.classList.add('is-missing')">` : "";
    const rankRecord = yearlyTopRanks.get(`${String(card.tour || "").toLowerCase()}|${rankNameKey(card.fullName || cardNameOf(card))}`);
    const bestRank = rankRecord ? `${rankRecord.year} 年终第 ${rankRecord.rank} 名` : "";
    const rarityLabel = isTournament ? "Tournament Card" : rare.label;
    const stats = isTournament
      ? `<dl class="card-stats">
          <div><dt>赛事</dt><dd>${escHtml(card.tournament || card.name || "")}</dd></div>
          <div><dt>城市</dt><dd>${escHtml(card.city || "")}${card.country ? `, ${escHtml(card.country)}` : ""}</dd></div>
          <div><dt>场地</dt><dd>${escHtml(surfaceZh(card.surface) || card.surface || "")}</dd></div>
          ${card.founded ? `<div><dt>创办</dt><dd>${escHtml(card.founded)}</dd></div>` : ""}
        </dl>`
      : `<dl class="card-stats">
          <div><dt>国籍</dt><dd>${escHtml(card.nationality || card.ioc || "")}</dd></div>
          <div><dt>出生</dt><dd>${card.born ? escHtml(String(card.born).slice(0, 4)) : "—"}</dd></div>
          <div><dt>持拍</dt><dd>${card.hand === "L" ? "左手" : card.hand === "R" ? "右手" : "—"}</dd></div>
          <div><dt>冠军</dt><dd>${card.titles ? fmt(card.titles) : "—"}</dd></div>
        </dl>`;
    const achievement = card.achievement ? `<p class="card-achievement">${escHtml(card.achievement)}</p>` : "";
    const productInfo = card.info ? `<p class="card-info">${escHtml(card.info)}</p>` : "";
    const number = card.number || card.serial || "";
    return `<article class="tcard rarity-${escHtml(card.rarity || "common")}${owned ? " is-owned" : ""}${compact ? " is-compact" : ""}" style="--card-accent:${escHtml(card.color || rare.color)}">
      ${playerCard ? "" : `<div class="tcard-top"><span>${escHtml(rarityLabel)}</span><span>No. ${escHtml(number || "—")}</span></div>`}
      <div class="tcard-photo${playerCard ? " is-player-card" : " is-tournament-card"}">${img || avatarOf(cardNameOf(card), card.ioc || card.country || "", true)}${playerCard ? `<span class="tcard-overlay-name">${escHtml(cardNameOf(card))}</span><div class="tcard-overlay-meta"><span>${escHtml(bestRank)}</span><b class="tour-mark">${String(card.tour || "").toUpperCase()}</b></div>` : `<span class="tournament-cn">${escHtml(card.name || "")}</span><span class="tournament-en">${escHtml(card.tournament || "")}</span><div class="tournament-caption"><b>${escHtml(surfaceZh(card.surface) || card.surface || "")}</b><span>${escHtml(card.surfaceQuote || card.info || "")}</span></div>`}</div>
      <h3 class="tcard-name">${escHtml(cardNameOf(card))}</h3>
      ${!playerCard ? stats : ""}
      ${!playerCard ? `${achievement}${productInfo}` : ""}
      <div class="tcard-foot">
        ${owned ? `<span class="owned-flag">已拥有${ownedAt ? ` · ${new Date(ownedAt).toLocaleDateString("zh-CN")}` : ""}</span>` : `<span class="tcard-price">${fmt(price)} 积分</span>`}
        ${compact ? "" : (owned
          ? `<button type="button" class="mini-btn ghost" disabled>已拥有</button>`
          : `<button type="button" class="mini-btn redeem" data-redeem="${escHtml(card.id)}" ${canAfford(price) ? "" : "disabled"}>${canAfford(price) ? "兑换" : `还差 ${fmt(price - data.points.balance)}`}</button>`)}
      </div>
    </article>`;
  }

  function bindCardActions(scope) {
    scope.querySelectorAll("[data-redeem]").forEach((btn) => btn.addEventListener("click", () => {
      const res = redeemCard(btn.dataset.redeem);
      if (!res.ok) { showToast(res.message, "warn"); return; }
      renderPlatform();
      $("storeBalance")?.scrollIntoView({ block: "center" });
    }));
  }

  function bindStoreSearch() {
    const input = $("storeSearch");
    if (!input) return;
    input.addEventListener("input", () => renderStoreSections());
  }
  function bindStoreFilters() {
    QA("[data-store-filter]").forEach((btn) => btn.addEventListener("click", () => {
      QA("[data-store-filter]").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderStoreSections();
    }));
  }

  let storeKindFilter = "all";
  function bindStoreKinds() {
    QA("[data-store-kind]").forEach((btn) => btn.addEventListener("click", () => {
      storeKindFilter = btn.dataset.storeKind || "all";
      QA("[data-store-kind]").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderStoreSections();
    }));
  }

  function renderStoreSections() {
    const playerBox = $("storePlayers");
    const tournamentBox = $("storeTournaments");
    const query = ($("storeSearch")?.value || "").trim().toLowerCase();
    const activeFilter = (Q("[data-store-filter].is-active") || {}).dataset?.storeFilter || "all";
    const cards = allCards();
    const playerSection = playerBox?.closest(".store-section");
    const tournamentSection = tournamentBox?.closest(".store-section");
    if (playerSection) playerSection.hidden = storeKindFilter === "tournament";
    if (tournamentSection) tournamentSection.hidden = storeKindFilter === "player";
    let list = cards;
    if (query) list = list.filter((c) => cardNameOf(c).toLowerCase().includes(query) || (c.fullName || "").toLowerCase().includes(query));
    const players = list.filter((c) => c.kind !== "tournament");
    const tournaments = list.filter((c) => c.kind === "tournament");
    if (playerBox) {
      const sorted = [...players].sort((a, b) => (RARITY[a.rarity]?.rank ?? 0) - (RARITY[b.rarity]?.rank ?? 0) || cardPrice(a) - cardPrice(b) || String(a.number || "").localeCompare(String(b.number || "")));
      const filtered = activeFilter === "owned" ? sorted.filter((c) => ownsCard(c.id))
        : activeFilter === "affordable" ? sorted.filter((c) => !ownsCard(c.id) && canAfford(cardPrice(c)))
        : activeFilter === "available" ? sorted.filter((c) => !ownsCard(c.id)) : sorted;
      playerBox.innerHTML = filtered.length ? filtered.map((c) => cardMarkup(c, { owned: ownsCard(c.id), ownedAt: data.cards.find((x) => x.id === c.id)?.at })).join("") : '<p class="fav-empty">没有符合条件的卡片。</p>';
      bindCardActions(playerBox);
    }
    if (tournamentBox) {
      const filtered = activeFilter === "owned" ? tournaments.filter((c) => ownsCard(c.id))
        : activeFilter === "affordable" ? tournaments.filter((c) => !ownsCard(c.id) && canAfford(cardPrice(c)))
        : activeFilter === "available" ? tournaments.filter((c) => !ownsCard(c.id)) : tournaments;
      tournamentBox.innerHTML = filtered.length ? filtered.map((c) => cardMarkup(c, { owned: ownsCard(c.id), ownedAt: data.cards.find((x) => x.id === c.id)?.at })).join("") : '<p class="fav-empty">没有符合条件的卡片。</p>';
      bindCardActions(tournamentBox);
    }
    const counter = $("storeCount");
    if (counter) counter.textContent = `共 ${cards.length} 张卡片 · 已拥有 ${data.cards.length} 张`;
  }

  function renderStore() {
    const panel = $("storeRoot");
    if (!panel) return;
    if (panel.dataset.ready !== "1") {
      panel.innerHTML = `
        <div class="store-hero card-surface">
          <div class="store-balance"><span>当前积分余额</span><strong id="storeBalance">${fmt(data.points.balance)}</strong><small>完成每日答题，每日最多可得 120 积分</small></div>
          <div class="store-rules">
            <span><i style="background:${RARITY.common.color}"></i>所有卡片 · 20 积分</span>
          </div>
        </div>
        <div class="store-toolbar">
          <label class="search-box"><span aria-hidden="true">⌕</span><input id="storeSearch" type="search" placeholder="搜索球员或赛事卡片" autocomplete="off"></label>
          <div class="store-filters" role="group" aria-label="卡片筛选">
            <button type="button" data-store-filter="all" class="is-active">全部</button>
            <button type="button" data-store-filter="available">未拥有</button>
            <button type="button" data-store-filter="affordable">可兑换</button>
            <button type="button" data-store-filter="owned">已拥有</button>
          </div>
          <div class="store-kind-filters" role="group" aria-label="卡片类别">
            <button type="button" data-store-kind="all" class="is-active">全部卡片</button>
            <button type="button" data-store-kind="player">球员卡</button>
            <button type="button" data-store-kind="tournament">赛事卡</button>
          </div>
          <span class="network-count" id="storeCount"></span>
        </div>
        <section class="store-section"><div class="panel-heading"><div><p class="eyebrow">球员收藏卡</p><h3>球员收藏卡</h3></div></div><div class="card-grid" id="storePlayers"></div></section>
        <section class="store-section"><div class="panel-heading"><div><p class="eyebrow">赛事收藏卡</p><h3>赛事收藏卡</h3></div></div><div class="card-grid" id="storeTournaments"></div></section>
        <section class="store-section"><div class="panel-heading"><div><p class="eyebrow">我的卡片</p><h3>我的卡片</h3></div></div><div class="card-grid" id="storeOwned"></div></section>`;
      panel.dataset.ready = "1";
      bindStoreSearch();
      bindStoreFilters();
      bindStoreKinds();
    }
    const bal = $("storeBalance");
    if (bal) bal.textContent = fmt(data.points.balance);
    renderStoreSections();
    const ownedBox = $("storeOwned");
    if (ownedBox) {
      const owned = data.cards.map((c) => ({ owned: c, card: cardCatalogEntry(c.id) })).filter((x) => x.card);
      ownedBox.innerHTML = owned.length ? owned.map(({ owned: o, card }) => cardMarkup(card, { owned: true, ownedAt: o.at })).join("") : '<p class="fav-empty">还没有卡片，兑换后会自动出现在「我的档案」中的「我的卡片」。</p>';
      bindCardActions(ownedBox);
    }
  }

  /* =============================================================
     渲染总控
     ============================================================= */
  function refreshBalance() {
    const badge = $("ptBalance");
    if (badge) badge.textContent = fmt(data.points.balance);
  }
  function refreshPageLinks() {
    QA("[data-page-link]").forEach((link) => {
      const tour = DOC().documentElement.dataset.tour || "atp";
      link.setAttribute("href", `?page=${link.dataset.pageLink}&tour=${tour}`);
    });
  }
  function renderPlatform() {
    refreshBalance();
    const page = DOC().documentElement.dataset.page || "home";
    if (page === "mytennis") renderMyTennis();
    if (page === "quiz") renderQuiz();
    if (page === "store") renderStore();
  }
  function afterChange(message) {
    save();
    checkAchievements(false);
    if (message) showToast(message, "info");
    refreshBalance();
    const page = DOC().documentElement.dataset.page || "home";
    if (page === "mytennis") renderMyTennis();
    if (page === "quiz" || page === "store") renderPlatform();
  }

  /* =============================================================
     页面初始化与事件
     ============================================================= */
  function bindProfileEditor() {
    const form = $("profileForm");
    if (!form) return;
    const input = $("nicknameInput");
    if (input) input.value = data.profile.nickname || "";
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const value = (input?.value || "").trim().slice(0, 24);
      data.profile.nickname = value;
      afterChange(value ? `昵称已更新为「${value}」` : "已清除昵称");
    });
  }

  function bindMyTennis() {
    QA("[data-pt-tab]").forEach((btn) => btn.addEventListener("click", () => {
      renderFavTab(btn.dataset.ptTab);
    }));
    $("favSearch")?.addEventListener("input", () => renderFavTab());
    $("resetData")?.addEventListener("click", () => {
      if (!window.confirm("确定要清空本机的个人数据（收藏、积分、答题进度、卡片、成就）吗？此操作不可撤销。")) return;
      data = emptyData();
      save();
      renderPlatform();
      showToast("个人数据已清空", "info");
    });
  }

  function bindPlatformEvents() {
    // 统一委托：任何带 data-fav 的按钮（收藏按钮由 app.js 渲染）
    DOC().addEventListener("click", (e) => {
      const btn = e.target.closest && e.target.closest("[data-fav]");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const kind = btn.dataset.fav;
      const id = btn.dataset.favId;
      const payload = { name: btn.dataset.favName || "", ioc: btn.dataset.favIoc || "", year: btn.dataset.favYear || "", tour: btn.dataset.favTour || "", tag: btn.dataset.favTag || "" };
      if (kind === "tournament") payload.tag = btn.dataset.favTag || "";
      toggleFav(kind, id, payload);
      // 内部按钮（球员档案、城市面板、最近赛果）由 app.js 渲染，收藏后需要重绘以更新按钮状态
      if (!btn.closest(".fav-item")) {
        const app = window.__appFavRefresh;
        if (typeof app === "function") app();
      }
      syncFavButtons();
    });
    // 详情跳转（由 app.js 的 Platform 钩子实现；不依赖 data-page-link）
    DOC().addEventListener("click", (e) => {
      const p = e.target.closest && e.target.closest("[data-pt-player]");
      if (p) { e.preventDefault(); openPlayerDetail(p.dataset.ptPlayer); return; }
      const m = e.target.closest && e.target.closest("[data-pt-match]");
      if (m) { e.preventDefault(); openMatchDetail(m.dataset.ptMatch); return; }
      const ev = e.target.closest && e.target.closest("[data-pt-event]");
      if (ev) { e.preventDefault(); openEventDetail(ev.dataset.ptEvent, ev.dataset.ptTour); }
    });
  }

  function syncFavButtons() {
    QA("[data-fav]").forEach((btn) => {
      const on = isFav(btn.dataset.fav, btn.dataset.favId);
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
      if (btn.tagName === "BUTTON") btn.textContent = on ? "★ 已收藏" : "☆ 收藏";
    });
  }

  /* ------------------------------ 启动 ------------------------------ */
  async function init() {
    load();
    const api = PLATFORM();
    Object.assign(api, {
      // 路由钩子：供 index.html 内联脚本调用
      onPageChange(page) {
        if (["mytennis", "quiz", "store"].includes(page)) renderPlatform();
      },
      render: renderPlatform,
      refreshBalance,
      onDataLoaded() {
        // 数据 ready 后刷新依赖赛果的界面
        if (DOC().documentElement.dataset.page === "mytennis") renderMyTennis();
        if (DOC().documentElement.dataset.page === "quiz") renderQuiz();
      },
      syncFavButtons,
      // 供 app.js 调用的收藏判断与探索记录
      isFav,
      toggleFav,
      recordExploreCity,
      recordRivalry,
      cityKeyOfEvent,
      matchKeyOf,
      avatarOf,
      levelZh,
      showToast,
      getTours: () => window.__ptTours || {},
      openPlayer: null,
      openMatch: null,
      openEvent: null,
      // 自检与调试
      _data: () => data,
      _setData: (d) => { data = normalizeData(d); checkAchievements(true); save(); renderPlatform(); },
      _export: exportData,
      _import: importData,
      _buildQuiz: (dateKey, tour) => buildQuizForDate(dateKey, tour),
      _submitAnswer: submitAnswer,
      _createQuiz: createOrResumeTodayQuiz,
      _getTodayQuiz: getTodayQuizState,
      _redeem: redeemCard,
      _achievements: achievementStatus,
      _catalog: () => catalog,
      _setCatalog: (cards, quiz) => { catalog.cards = cards || []; catalog.quiz = quiz || []; catalog.loaded = true; catalog.fetched = true; },
      _loadCatalog: loadCatalog,
      _rarity: RARITY,
      _setRoot: (r) => { root = r; },
      _hash: (s) => hash32(s)
    });
    bindProfileEditor();
    bindMyTennis();
    bindPlatformEvents();
    refreshBalance();
    // 加载卡片/题目目录（失败则使用内置兜底）
    await loadCatalog();
    // 目录可用后重绘当前页
    renderPlatform();
  }

  let inited = false;
  const initOnce = () => { if (inited) return; inited = true; init(); };
  if (typeof window !== "undefined") window.__ptInit = initOnce;
  if (typeof document !== "undefined" && document.readyState !== "loading") initOnce();
  else if (typeof window !== "undefined") window.addEventListener("DOMContentLoaded", initOnce);
})();

