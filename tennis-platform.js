/* =============================================================
   球场之上 · 个性化平台（Personalized Tennis Platform）
   -------------------------------------------------------------
   功能：My Tennis 个人主页与收藏 / Tennis Daily Quiz 每日挑战
   （卡片商店、积分系统、我的卡片与成就徽章已移除；球员收藏卡样式改由世界地图的赛事详情展示）

   数据模型（全部存 LocalStorage，不重复存储赛果本体）：
     favs: {
       players:    [{ id, name, ioc, addedAt }]   // 球员 ID 来自球员表 / 赛果
       matches:    [{ id, addedAt }]               // id = `${tid}|${date}|${round}|${w}|${l}`
       events:     [{ id, addedAt, name, year, tour }]  // id = 赛事目录 id，如 atp:2024-580
       tournaments:[{ id, addedAt, tag, name, tour }]  // id = `${tour}:${catalogue tag}` 赛事系列
     }
     quiz:   { [日期]: { date, tour, index, answers[], total } }
     progress: { answered, correct, perfectDays, firstQuizDone, firstQuizDate }
     profile: { nickname }
     explore: { cities: [...], rivalries: [...] } // 已探索城市与交手关系计数

   每日答题只记录进度与答对情况，不再计分（积分系统已移除）。
   所有界面文字与赛果一致用中文，赛事名沿用原数据。
   ============================================================= */
(function () {
  "use strict";

  const STORE_KEY = "courtAndConnections.v1";
  const PLATFORM = () => (typeof window !== "undefined" ? (window.Platform || (window.Platform = {})) : (globalThis.Platform || (globalThis.Platform = {})));
  const SAVE_VERSION = 1;
  const MAX_PLAYS_PER_DAY = 1;
  const QUESTIONS_PER_DAY = 5;

  const SURFACE_ZH = { Hard: "硬地", Clay: "红土", Grass: "草地", Carpet: "地毯" };

  /* ------------------------------ 工具 ------------------------------ */
  const $ = (id) => (root && root.getElementById ? root.getElementById(id) : document.getElementById(id));
  const Q = (sel, scope = root) => (scope && scope.querySelector ? scope.querySelector(sel) : document.querySelector(sel));
  const QA = (sel, scope = root) => (scope && scope.querySelectorAll ? Array.from(scope.querySelectorAll(sel)) : Array.from(document.querySelectorAll(sel)));
  const DOC = () => (root && root.documentElement ? root : document);
  const escHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n) => new Intl.NumberFormat("zh-CN").format(Number(n) || 0);
  const pad2 = (n) => String(n).padStart(2, "0");

  function padNumber(d) { return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`; }
  /** 本地日期的 YYYY-MM-DD；题目固定与每日一次挑战都以它为准。 */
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
      explore: { cities: [], rivalries: [] },
      meta: { created: null, updated: null, playsByDay: {}, quizSeed }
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
    // 旧数据里的 cards / achievements / achievementsAt / points（积分与流水）已移除，这里丢弃而不保留
    base.explore = { cities: [...new Set(pick(raw.explore?.cities).map(String))], rivalries: [...new Set(pick(raw.explore?.rivalries).map(String))] };
    base.meta = { ...base.meta, ...(raw.meta && typeof raw.meta === "object" ? raw.meta : {}) };
    base.meta.playsByDay = base.meta.playsByDay && typeof base.meta.playsByDay === "object" ? base.meta.playsByDay : {};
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

  // Internal backup hooks remain available to the project's automated self-check.
  function exportData() {
    save();
    return JSON.stringify({ app: "court-and-connections", version: SAVE_VERSION, exportedAt: new Date().toISOString(), data }, null, 2);
  }
  function importData(text) {
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { return { ok: false, message: "不是合法的 JSON 文件" }; }
    const raw = parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed;
    if (!raw || typeof raw !== "object" || !("favs" in raw)) return { ok: false, message: "无法识别的个人数据" };
    data = normalizeData(raw); save(); renderPlatform();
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

  /* ------------------------------ 目录（固定题目） ------------------------------ */
  const catalog = { cards: [], quiz: [], loaded: false, fetched: false };
  // 球员历年最佳年终排名：key = `${tour}|${归一化姓名}`，供「我的球员」卡片显示最佳年终排名
  let yearlyTopRanks = new Map();
  const rankNameKey = (value) => String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’'`]/g, "").replace(/[^a-zA-Z0-9]+/g, " ").trim().toLowerCase();

  async function loadCatalog() {
    if (catalog.fetched) return;
    catalog.fetched = true;
    try {
      const res = await fetch("./data/collectibles.json");
      if (res.ok) {
        const json = await res.json();
        catalog.quiz = Array.isArray(json.quiz) ? json.quiz : [];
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
    } catch (error) {
      // 没有 JSON 目录时使用数据自动题
    }
    catalog.loaded = true;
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
    if (Number(optionIndex) === q.answer) data.progress.correct += 1;
    entry.index = Math.min(questionIndex + 1, questions.length);
    let finished = false;
    if (entry.index >= questions.length) {
      finished = true;
      entry.finished = true;
      const correctCount = entry.answers.reduce((sum, a, i) => sum + (a === questions[i].answer ? 1 : 0), 0);
      entry.correctCount = correctCount;
      data.meta.playsByDay[dateKey] = (data.meta.playsByDay[dateKey] || 0) + 1;
      if (correctCount === questions.length) data.progress.perfectDays += 1;
    }
    if (finished) data.progress.firstQuizDone = true;
    afterChange(finished ? `挑战完成！答对 ${entry.correctCount} / ${entry.total} 题` : "");
    return { ok: true, correct: Number(optionIndex) === q.answer, answer: q.answer, explain: q.explain, finished, correctCount: entry.correctCount };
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

  /** 某赛事系列最近的 N 届赛事（按年份倒序，取最近的 N 个年份；年份缺失的赛事忽略）。 */
  function recentTournamentEvents(tour, tag, count = 2) {
    const events = allToursData()[tour]?.events || [];
    const wanted = String(tag || "");
    if (!wanted) return [];
    const byYear = new Map();
    for (const e of events) {
      if (String(e.catalogue || "") !== wanted) continue;
      const y = Number(e.year) || 0;
      if (y && !byYear.has(y)) byYear.set(y, e);
    }
    return [...byYear.entries()].sort((a, b) => b[0] - a[0]).slice(0, count).map(([, e]) => e);
  }

  /** 某届赛事大致举办的月份与时段（按开赛日 start 推算）：如 2026-01-19 →「1月中旬」，2025-06-30 →「6月末」。
   *  1—10 日 = 初；11—20 日 = 中；21 日以后 = 末。供「我的巡回赛」的签表卡片显示（不再显示收藏日期）。 */
  function eventMonthLabel(e) {
    const start = String((e && e.start) || "");
    if (!/^\d{8}$/.test(start)) return "";
    const month = Number(start.slice(4, 6));
    const day = Number(start.slice(6, 8));
    if (!month || !day) return "";
    const part = day <= 10 ? "初" : day <= 20 ? "中" : "末";
    return `${month}月${part}`;
  }

  /** 「我的巡回赛」卡片下方：最近两届比赛的单打签表缩略图（点缩略图打开全站签表查看器；没有签表时给出说明）。
   *  说明文字放在签表图片正下方（不压在图片上）：年份 + 举办月份时段 + 赛事 + 签位数 + 冠军，不写收藏时间。 */
  function recentDrawsHtml(t) {
    const tag = t.tag || t.name || "";
    const tour = t.tour === "wta" ? "wta" : "atp";
    const draws = allToursData().draws || {};
    const events = recentTournamentEvents(tour, tag, 2);
    const title = `近两届签表${events.length ? `（${events.map((e) => e.year).join("、")}）` : ""}`;
    let cards = "";
    if (!events.length) {
      cards = `<p class="fseries-draws-empty">数据载入后会显示该赛事系列最近两届的单打签表。</p>`;
    } else {
      cards = events.map((e) => {
        const d = draws[e.id];
        const when = eventMonthLabel(e);
        if (!d) return `<div class="fseries-draw fseries-draw--none"><strong>${escHtml(e.year)}${when ? ` · ${escHtml(when)}` : ""} ${escHtml(e.name)}</strong><span>暂无签表</span></div>`;
        const file = `./${String(d.file).replace(/^\.?\//, "")}`;
        const alt = `${e.year} ${when ? `${when} ` : ""}${e.name} 单打签表小图`;
        return `<figure class="fseries-fig">
          <button type="button" class="fseries-draw" data-pt-draw-open="${escHtml(e.id)}" data-pt-month="${escHtml(when)}" title="点击查看 ${escHtml(e.year)} ${escHtml(e.name)} 单打签表大图" aria-label="查看 ${escHtml(e.year)} ${escHtml(e.name)} 单打签表大图">
            <img src="${escHtml(file)}" alt="${escHtml(alt)}" loading="lazy">
            <span class="fseries-draw-zoom" aria-hidden="true">点击放大 ⤢</span>
          </button>
          <figcaption class="fseries-draw-cap"><b>${escHtml(e.year)}</b>${when ? ` · ${escHtml(when)}` : ""} · ${escHtml(e.name)}${d.size ? ` · ${d.size}签` : ""}${e.champion ? ` · 冠军 ${escHtml(e.champion)}` : ""}</figcaption>
        </figure>`;
      }).join("");
    }
    return `<div class="fseries-draws"><p class="fseries-draws-title">${escHtml(title)}</p><div class="fseries-draw-grid">${cards}</div></div>`;
  }

  function playerPhoto(profile) {
    if (profile && profile.photo) return profile.photo;
    return "";
  }
  function avatarOf(name, ioc, big = false) {
    return `<span class="pt-avatar${big ? " is-big" : ""}"><b>${escHtml((name || "?").split(" ").map((x) => x[0]).slice(0, 2).join("").toUpperCase())}</b><i>${escHtml(ioc || "")}</i></span>`;
  }

  function renderMyTennis() {
    // 各区块通过具体 id 访问（profileCard / favList …）；只有页面节存在时才渲染
    if (!Q(".page-mytennis") && !$("profileCard")) return;
    const profile = $("profileCard");
    if (profile) {
      const counts = favCounts();
      profile.innerHTML = `
        <div class="profile-head">
          <div class="profile-identity">
            <p class="eyebrow">个人档案</p>
          </div>
        </div>
        <div class="profile-stats">
          <div><strong>${fmt(counts.players)}</strong><span>收藏球员</span></div>
          <div><strong>${fmt(counts.matches)}</strong><span>收藏比赛</span></div>
          <div><strong>${fmt(counts.events + counts.tournaments)}</strong><span>收藏赛事</span></div>
        </div>`;
    }
    renderFavTab("players");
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
    // 「我的球员」用球员卡卡片墙；其余分类仍是列表，所以切回列表时要清掉卡片墙的类名
    list.classList.toggle("fav-list--cards", tab === "players");
    let rows = "";
    if (tab === "players") {
      if (!counts.players) { list.innerHTML = emptyState("还没有收藏任何球员。进入「关系网络」，点击球员节点后在右侧球员档案里点击 ☆ 收藏；也可以在世界地图的球员卡角落点 ☆。"); return; }
      let items = [...data.favs.players].sort((a, b) => b.addedAt - a.addedAt);
      const idx = buildPlayerIndex();
      if (query) items = items.filter((p) => (p.name || "").toLowerCase().includes(query) || (p.ioc || "").toLowerCase().includes(query));
      rows = items.length ? myFavPlayerCardsHtml(items, idx) : emptyState("没有符合搜索条件的球员。");
      list.innerHTML = rows;
      list.querySelectorAll("[data-pt-unfav]").forEach((btn) => btn.addEventListener("click", () => {
        toggleFav(btn.dataset.ptUnfav, btn.dataset.ptId, {});
        renderPlatform();
      }));
      return;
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
              <small>${f.tour === "wta" ? "WTA" : "ATP"} · 赛事数据未载入或不在目录中</small>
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
            <small>${e.champion ? `冠军 ${escHtml(e.champion)}${e.final_score ? `（${escHtml(e.final_score)}）` : ""}` : "未收录决赛记录"}</small>
          </div>
          <div class="fav-actions">
            <button type="button" class="mini-btn" data-pt-open-event="${escHtml(f.id)}" data-pt-tour="${escHtml(e.id.startsWith("wta:") ? "wta" : "atp")}">查看详情</button>
            <button type="button" class="mini-btn ghost" data-pt-unfav="event" data-pt-id="${escHtml(f.id)}">取消收藏</button>
          </div>
        </article>`;
      }).join("");
      const tournamentRows = tournamentItems.filter((t) => !query || (t.name || "").toLowerCase().includes(query)).map((t) => {
        const website = window.getTournamentWebsite?.(t.name || t.tag, t.tour);
        const drawHtml = recentDrawsHtml(t);
        return `\n        <article class="fav-item fav-series">
          <div class="fav-main">
            <strong>${escHtml(t.name || t.tag)} <span class="series-tag">赛事系列</span></strong>
            <small>${escHtml(t.tour.toUpperCase())} · 每届举办月份见下方签表（近两届）</small>
          </div>
          <div class="fav-actions">
            ${website ? `<a class="mini-btn" href="${escHtml(website.url)}" target="_blank" rel="noopener noreferrer" title="${escHtml(website.name || "巡回赛官方网站")}">官方网站 ↗</a>` : ""}
            <button type="button" class="mini-btn ghost" data-pt-unfav="tournament" data-pt-id="${escHtml(t.id)}">取消收藏</button>
          </div>
          ${drawHtml}
        </article>`;
      }).join("");
      rows = (tournamentRows + eventRows) || emptyState("没有符合搜索条件的赛事。");
    }
    list.innerHTML = rows;
    bindFavActions(list);
  }

  /* 「我的球员」卡片墙：与世界地图赛事详情里的彩色球员卡同一版式（深色卡面 + 描边相框），
     每张卡右侧直接展开该球员的基础信息；整张卡仍可点击进入该球员的交手网络。 */
  const MY_FAV_CARD_THEMES = ["sage", "plum"];
  /** 球员照片路径（与地图球员卡同一来源：images/players/manifest.json 的 file），找不到时按姓名生成 slug 兜底。 */
  function photoOf(name) {
    const photos = allToursData().photos || {};
    const key = rankNameKey(name);
    if (photos[key]) return `./${photos[key]}`;
    const slug = String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return slug ? `./images/players/${slug}.jpg` : "";
  }
  /** 与地图球员卡一致的姓名首字母占位（img 识别加载失败时退回它）。 */
  function initialOf(name) {
    const text = String(name || "").trim();
    return text ? text.slice(0, 1).toUpperCase() : "?";
  }
  /** 找出该球员在赛果数据里真正出场的巡回赛（ATP 优先），找不到则退回「全部巡回赛」按 ID 首匹配。 */
  function toursOfPlayer(playerId) {
    const tours = allToursData();
    const has = (t) => (tours[t]?.matches || []).some((m) => m.w === playerId || m.l === playerId);
    return ["atp", "wta"].filter(has);
  }
  function myFavPlayerCardsHtml(items, idx) {
    return `<div class="mpc-grid">${items.map((p, i) => {
      const activeTours = toursOfPlayer(p.id);
      const entries = [["atp", idx.get(`atp|${p.id}`)], ["wta", idx.get(`wta|${p.id}`)]];
      const preferred = activeTours[0] || (entries.find(([, full]) => full && !full._fallback) || [""])[0];
      const exact = entries.find(([t]) => t === preferred && idx.get(`${t}|${p.id}`));
      const tour = exact ? preferred : (entries.find(([, full]) => full && !full._fallback) || entries.find(([, full]) => full) || [""])[0] || preferred;
      const full = (tour && idx.get(`${tour}|${p.id}`)) || {};
      const name = p.name || full.name || "球员 " + p.id;
      const ioc = p.ioc || full.ioc || "";
      const photoFile = photoOf(name);
      const rankRecord = yearlyTopRanks.get(`${tour}|${rankNameKey(name)}`);
      const bestRank = rankRecord ? `${rankRecord.year} 年终第 ${rankRecord.rank} 名` : "";
      const stats = [
        ["国籍", escHtml(ioc || "未知")],
        ["持拍手", full.hand === "L" ? "左手" : full.hand === "R" ? "右手" : "—"],
        ["出生年份", full.born ? escHtml(String(full.born).slice(0, 4)) : "—"],
        ["身高", full.height ? `${escHtml(full.height)} cm` : "—"],
        ["冠军", full.titles !== undefined && full.titles !== null ? `${fmt(full.titles)} 个` : "—"],
        ["最佳年终排名", rankRecord ? `第 ${fmt(rankRecord.rank)} 名（${escHtml(rankRecord.year)}）` : "—"]
      ];
      const tourLabel = activeTours.length ? activeTours.map((t) => t.toUpperCase()).join(" / ") : (tour ? tour.toUpperCase() : "");
      const status = tourLabel ? `${tourLabel} 单打` : "巡回赛未知";
      const openTour = activeTours[0] || tour || "atp";
      return `<div class="mpc-row">
        <div class="mpc-card theme-${MY_FAV_CARD_THEMES[i % MY_FAV_CARD_THEMES.length]}">
          <button type="button" class="event-player-open" data-pt-open-player="${escHtml(p.id)}" data-pt-tour="${escHtml(openTour)}" aria-label="查看 ${escHtml(name)} 的交手网络" title="查看 ${escHtml(name)} 的交手网络">
            <span class="event-player-photo"><span class="mpc-initial" aria-hidden="true">${escHtml(initialOf(name))}</span>${photoFile ? `<img src="${escHtml(photoFile)}" alt="${escHtml(name)}" loading="lazy" onerror="this.remove()">` : ""}<span class="event-player-name">${escHtml(name)}</span><span class="event-player-rank">${escHtml(bestRank || "年终排名未收录")}</span><b class="event-player-tour">${escHtml(openTour.toUpperCase())}</b></span>
            <span class="event-player-meta"><span class="event-player-en">${escHtml(name)}</span><span class="event-player-count">${escHtml(status)}</span></span>
          </button>
        </div>
        <div class="mpc-info">
          <div class="mpc-info-head">
            <strong class="mpc-name">${escHtml(name)}</strong>
            <button type="button" class="mini-btn ghost mpc-unfav" data-pt-unfav="player" data-pt-id="${escHtml(p.id)}" aria-label="取消收藏 ${escHtml(name)}" title="取消收藏">★ 已收藏</button>
          </div>
          <dl class="mpc-stats">${stats.map(([dt, dd]) => `<div><dt>${dt}</dt><dd>${dd}</dd></div>`).join("")}</dl>
          <p class="mpc-foot">${escHtml(status)} · 收藏于 ${new Date(p.addedAt).toLocaleDateString("zh-CN")}</p>
        </div>
      </div>`;
    }).join("")}</div>`;
  }

  function bindFavActions(list) {
    list.querySelectorAll("[data-pt-unfav]").forEach((btn) => btn.addEventListener("click", () => {
      toggleFav(btn.dataset.ptUnfav, btn.dataset.ptId, {});
      renderPlatform();
    }));
    list.querySelectorAll("[data-pt-open-player]").forEach((btn) => btn.addEventListener("click", () => openPlayerDetail(btn.dataset.ptOpenPlayer, { tour: btn.dataset.ptTour || "" })));
    list.querySelectorAll("[data-pt-open-match]").forEach((btn) => btn.addEventListener("click", () => openMatchDetail(btn.dataset.ptOpenMatch)));
    list.querySelectorAll("[data-pt-open-event]").forEach((btn) => btn.addEventListener("click", () => openEventDetail(btn.dataset.ptOpenEvent, btn.dataset.ptTour)));
  }

  /* ------------------------------ 详情跳转 ------------------------------ */
  function openPlayerDetail(playerId, options = {}) {
    const tours = allToursData();
    // 调用方已知巡回赛（如「我的球员」卡片上标注的 ATP / WTA）时以它为准，避免同一 ID 在两条巡回赛里都有记录时选错
    const hint = options && (options.tour === "wta" || options.tour === "atp") ? options.tour : "";
    // 注意：app.js 的 openPlayer(tour, playerId) 会按当前数据里的球员/赛果来「恢复」待选中的球员，
    // 而本地球员 ID 在 ATP 与 WTA 之间可能重复（如 101948 两边都是 Pete Sampras），因此这里不做全局寻人，
    // 直接沿用卡片上标注的巡回赛与球员 ID。
    const tour = hint || (tours.atp?.players?.some((p) => p.id === playerId) ? "atp" : "wta");
    if (PLATFORM().openPlayer) { PLATFORM().openPlayer(tour, playerId, options); return; }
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
            <li><b>5</b> 每日五题</li>
            <li><b>✓</b> 逐题记录答对情况</li>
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
    const progressLabel = entry.finished
      ? `已答 ${answered} / ${questions.length} 题`
      : `已答 ${answered} / ${questions.length} 题 · 当前第 ${entry.index + 1} 题`;
    const progressBar = `<div class="quiz-progress"><span>${progressLabel}</span><div class="quiz-progress-track"><span style="width:${(answered / questions.length * 100).toFixed(0)}%"></span></div><span>答对 <b>${correct}</b> / ${questions.length} 题</span></div>`;
    if (entry.finished) {
      panel.innerHTML = `
        <section class="quiz-result card-surface">
          ${progressBar}
          <p class="eyebrow">每日答题 / ${escHtml(dateKey)} · 结果</p>
          <h2>今日挑战完成</h2>
          <div class="result-headline">
            <div class="result-score"><strong>${entry.correctCount ?? correct}</strong><span>/ ${questions.length} 题答对</span></div>
          </div>
          <div class="quiz-review">${questions.map((q, i) => reviewBlock(q, i, entry.answers[i])).join("")}</div>
          <div class="quiz-actions">
            <a class="primary-btn" href="?page=mytennis" data-page-link="mytennis">查看我的档案</a>
          </div>
          <p class="quiz-note">每日挑战每天只能完成一次；明天（${nextDateKey()}）将开放新一轮题目。</p>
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
        <details class="quiz-hint-box" id="quizHint"><summary>查看提示</summary><p>${escHtml(current.hint || current.explain || "请回忆题目涉及的网球知识。")}</p></details>
        <div class="quiz-options" role="radiogroup" aria-label="选择答案">
          ${current.options.map((opt, i) => `<button type="button" class="quiz-option" data-quiz-opt="${i}"><span>${String.fromCharCode(65 + i)}</span>${escHtml(opt)}</button>`).join("")}
        </div>
        <p class="quiz-hint">答对不扣分、答错也不扣分；五题完成后可回看每题解析。</p>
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
    return `<div class="quiz-history"><h3>历史记录</h3><ul>${history.slice(0, 14).map((h) => `<li><span>${escHtml(h.date)}</span><span>${h.finished ? `${h.correctCount ?? 0}/${h.total ?? QUESTIONS_PER_DAY} 题答对` : "进行中"}</span></li>`).join("")}</ul></div>`;
  }

  /* =============================================================
     渲染总控
     ============================================================= */
  function refreshPageLinks() {
    QA("[data-page-link]").forEach((link) => {
      const tour = DOC().documentElement.dataset.tour || "atp";
      link.setAttribute("href", `?page=${link.dataset.pageLink}&tour=${tour}`);
    });
  }
  function renderPlatform() {
    const page = DOC().documentElement.dataset.page || "home";
    if (page === "mytennis") renderMyTennis();
    if (page === "quiz") renderQuiz();
  }
  function afterChange(message) {
    save();
    if (message) showToast(message, "info");
    const page = DOC().documentElement.dataset.page || "home";
    if (page === "mytennis") renderMyTennis();
    if (page === "quiz") renderPlatform();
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
      if (!window.confirm("确定要清空本机的个人数据（收藏、答题进度）吗？此操作不可撤销。")) return;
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
      const before = isFav(kind, id);
      toggleFav(kind, id, payload);
      const changed = isFav(kind, id) !== before;
      // 赛事详情里球员卡角落的收藏按钮（data-fav-title）：在面板内原地更新文案，不再触发 app.js 的重绘（重绘会重建面板并丢失滚动位置）
      if (btn.hasAttribute("data-fav-title")) {
        const onNow = isFav(kind, id);
        btn.classList.toggle("is-active", onNow);
        btn.setAttribute("aria-pressed", String(onNow));
        btn.textContent = onNow ? "★" : "☆";
        btn.title = onNow ? "已收藏，点击取消" : "收藏球员";
        const nm = btn.dataset.favName || "";
        btn.setAttribute("aria-label", `${onNow ? "取消收藏" : "收藏"} ${nm}`.trim());
        const card = btn.closest ? btn.closest(".event-player-card") : null;
        if (card) card.classList.toggle("is-fav", onNow);
        return;
      }
      // 事件详情里的赛事系列星标（data-fav-text）：只改星标字符，不整块重绘面板（避免滚动位置变化）
      if (btn.hasAttribute("data-fav-text")) {
        const onNow = isFav(kind, id);
        btn.classList.toggle("is-active", onNow);
        btn.setAttribute("aria-pressed", String(onNow));
        btn.textContent = onNow ? "★" : "☆";
        return;
      }
      // 内部按钮（球员档案、最近赛果）由 app.js 渲染，收藏后需要重绘以更新按钮状态；
      // 平台模块尚未就绪时（toggleFav 失败）不重绘，保留当前 DOM 不受影响
      if (changed && !btn.closest(".fav-item")) {
        const app = window.__appFavRefresh;
        if (typeof app === "function") app();
      }
      syncFavButtons();
    });
    // 详情跳转（由 app.js 的 Platform 钩子实现；不依赖 data-page-link）
    // 我的球员卡片墙：点整张卡（事件委托，重绘后仍有效）进入该球员的交手网络
    DOC().addEventListener("click", (e) => {
      const open = e.target.closest && e.target.closest("[data-pt-open-player]");
      if (open) {
        if (e.target.closest("[data-pt-unfav]")) return;
        e.preventDefault();
        openPlayerDetail(open.dataset.ptOpenPlayer, { tour: open.dataset.ptTour || "" });
        return;
      }
      const p = e.target.closest && e.target.closest("[data-pt-player]");
      if (p) { e.preventDefault(); openPlayerDetail(p.dataset.ptPlayer); return; }
      const m = e.target.closest && e.target.closest("[data-pt-match]");
      if (m) { e.preventDefault(); openMatchDetail(m.dataset.ptMatch); return; }
      const ev = e.target.closest && e.target.closest("[data-pt-event]");
      if (ev) { e.preventDefault(); openEventDetail(ev.dataset.ptEvent, ev.dataset.ptTour); return; }
      // 「我的巡回赛」卡片下的近两届签表小图：打开全站签表查看器（大图）
      const drawOpen = e.target.closest && e.target.closest("[data-pt-draw-open]");
      if (drawOpen) {
        e.preventDefault();
        if (typeof window !== "undefined" && window.Platform && typeof window.Platform.openDraw === "function") window.Platform.openDraw(drawOpen.dataset.ptDrawOpen);
        else showToast("签表查看器尚未就绪，请稍候再试。", "warn");
      }
    });
  }

  function syncFavButtons() {
    QA("[data-fav]").forEach((btn) => {
      const on = isFav(btn.dataset.fav, btn.dataset.favId);
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
      // 普通收藏按钮改写为“★ 已收藏 / ☆ 收藏”；
      // 星标类按钮（城市面板的赛事系列 data-fav-text、球员卡角落的星标 data-fav-title）只显示单个 ★ / ☆。
      if (btn.hasAttribute("data-fav-text") || btn.hasAttribute("data-fav-title")) {
        btn.textContent = on ? "★" : "☆";
      } else if (btn.tagName === "BUTTON") {
        btn.textContent = on ? "★ 已收藏" : "☆ 收藏";
      }
      const card = btn.hasAttribute("data-fav-title") && btn.closest ? btn.closest(".event-player-card") : null;
      if (card) {
        card.classList.toggle("is-fav", on);
        btn.title = on ? "已收藏，点击取消" : "收藏球员";
        const nm = btn.dataset.favName || "";
        btn.setAttribute("aria-label", `${on ? "取消收藏" : "收藏"} ${nm}`.trim());
      }
    });
  }

  /* ------------------------------ 启动 ------------------------------ */
  async function init() {
    load();
    const api = PLATFORM();
    Object.assign(api, {
      // 路由钩子：供 index.html 内联脚本调用
      onPageChange(page) {
        if (["mytennis", "quiz"].includes(page)) renderPlatform();
      },
      render: renderPlatform,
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
      _setData: (d) => { data = normalizeData(d); save(); renderPlatform(); },
      _export: exportData,
      _import: importData,
      _buildQuiz: (dateKey, tour) => buildQuizForDate(dateKey, tour),
      _submitAnswer: submitAnswer,
      _createQuiz: createOrResumeTodayQuiz,
      _getTodayQuiz: getTodayQuizState,
      _catalog: () => catalog,
      _setCatalog: (quiz) => { catalog.quiz = Array.isArray(quiz) ? quiz : []; catalog.loaded = true; catalog.fetched = true; },
      _loadCatalog: loadCatalog,
      _setRoot: (r) => { root = r; },
      _hash: (s) => hash32(s)
    });
    bindProfileEditor();
    bindMyTennis();
    bindPlatformEvents();
    // 加载固定题目目录（失败则只用数据自动题）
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

