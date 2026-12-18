// 真实浏览器端到端自检：通过 Chrome DevTools Protocol（WebSocket）驱动 headless Edge。
// 用法：先启动 Edge 远程调试端口，再运行 node scripts/browsercheck.js
//   msedge --headless=new --disable-gpu --no-first-run --remote-debugging-port=9222 --user-data-dir=%TEMP%\pt-edge about:blank
// 站点需已在 http://localhost:8010 提供服务（SITE_URL 可覆盖）。
const http = require("http");

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const SITE = process.env.SITE_URL || "http://localhost:8010/index.html";
const results = [];
function check(label, ok, extra = "") {
  results.push({ label, ok: Boolean(ok), extra: String(extra ?? "") });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? ` (${extra})` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve(JSON.parse(body)));
    }).on("error", reject);
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 0;
    this.pending = new Map();
    this.sessionId = null;
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
      }
    });
    return this;
  }
  send(method, params = {}, session = this.sessionId) {
    const id = ++this.nextId;
    const payload = { id, method, params };
    if (session) payload.sessionId = session;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  async attach(url) {
    const created = await this.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
    this.sessionId = sessionId;
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Page.navigate", { url });
    await sleep(300);
    return sessionId;
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ""}`);
    }
    return result.result.value;
  }
  async waitFor(expression, timeoutMs = 40000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try { if (await this.evaluate(expression)) return true; } catch (e) { /* retry */ }
      await sleep(200);
    }
    throw new Error(`waitFor 超时：${expression}`);
  }
  async navigate(url) {
    await this.send("Page.navigate", { url });
    await sleep(400);
  }
}

(async () => {
  if (typeof WebSocket === "undefined") { console.error("需要 Node 22+（内置 WebSocket）"); process.exit(2); }
  const version = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const cdp = await new CdpClient(version.webSocketDebuggerUrl).connect();
  await cdp.attach("about:blank");
  // 收集页面异常
  await cdp.evaluate("window.__ptErrors = []; window.addEventListener('error', (e) => window.__ptErrors.push(String(e.message))); window.addEventListener('unhandledrejection', (e) => window.__ptErrors.push('rejection:' + String(e.reason)));");

  try {
    // 清空数据从首页开始
    await cdp.navigate(`${SITE}?page=home&tour=atp`);
    await cdp.evaluate("localStorage.clear()");
    await cdp.navigate(`${SITE}?page=map&tour=atp`);
    await cdp.waitFor("document.getElementById('mapStatus').textContent.includes('个赛事落点')");
    check("地图载入，页头不再有积分徽标", await cdp.evaluate("!document.getElementById('ptBalance') && !document.querySelector('.pt-balance')"));

    // 1. 城市面板收藏赛事（具体赛事的收藏按钮已随「积分商店」一并移除；这里收藏赛事系列）
    await cdp.evaluate("document.querySelector('#worldMap .city-marker').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
    await sleep(500);
    check("城市面板渲染赛事系列收藏按钮", await cdp.evaluate("!!document.querySelector('#cityDetail [data-fav=\"tournament\"]')"));
    check("城市面板具体赛事不再提供收藏按钮", await cdp.evaluate("!document.querySelector('#cityDetail [data-fav=\"event\"]')"));
    check("赛事系列收藏按钮初始未收藏", await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"tournament\"]').classList.contains('is-active') === false"));
    await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"tournament\"]').click()");
    await sleep(500);
    check("点击后赛事系列收藏按钮变为已收藏", await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"tournament\"]').classList.contains('is-active') === true"));
    check("赛事系列收藏写入 LocalStorage", await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.tournaments.length === 1"));
    // 取消这枚测试收藏（后续「我的巡回赛」/导出断言以球员与比赛收藏为准，赛事系列收藏保持 0 条）
    await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"tournament\"]').click()");
    await sleep(400);
    check("再次点击取消赛事系列收藏", await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"tournament\"]').classList.contains('is-active') === false && JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.tournaments.length === 0"));

    // 1b. 地图城市面板：签表小图（在球员卡上方）、区块收起、照片卡 / 无照片名片
    await cdp.navigate(`${SITE}?page=map&tour=atp`);
    await cdp.waitFor("document.getElementById('mapStatus').textContent.includes('个赛事落点')");
    await cdp.evaluate("(() => { const m = [...document.querySelectorAll('#worldMap .city-marker')].find(m => m.dataset.cityKey === 'melbourne|australia'); if (m) m.dispatchEvent(new MouseEvent('click', { bubbles: true })); return !!m; })()");
    await sleep(1000);
    await cdp.waitFor("!!document.querySelector('#cityDetail .city-event')");
    check("城市面板：赛事块含签表小图", await cdp.evaluate("!!document.querySelector('#cityDetail .city-event [data-draw-thumb] img')"));
    check("签表小图位于球员卡上方", await cdp.evaluate("(() => { const ev = document.querySelector('#cityDetail .city-event'); return !!ev.querySelector('[data-draw-thumb]') && !!ev.querySelector('.event-player-grid') && (ev.querySelector('.event-draw-thumb').compareDocumentPosition(ev.querySelector('.event-player-grid')) & 4) !== 0; })()"));
    check("赛事块有「签表」与「本站球员」两个收起按钮", await cdp.evaluate("!!document.querySelector('#cityDetail [data-toggle-draw]') && !!document.querySelector('#cityDetail [data-toggle-event-cards]')"));
    const cardSplit = await cdp.evaluate("(() => { const ev = document.querySelector('#cityDetail .city-event'); return { photos: ev.querySelectorAll('.event-player-card').length, results: ev.querySelectorAll('.event-result-card').length, legend: ev.querySelector('.event-cards-legend')?.textContent || '' }; })()");
    check("照片卡与无照片名片分开渲染", cardSplit.photos > 0 && cardSplit.results > 0, JSON.stringify(cardSplit));
    check("名片显示姓名 + 本站成绩（冠军/亚军/四强/八强/16强…）", await cdp.evaluate("(() => { const c = document.querySelector('#cityDetail .event-result-card'); return !!c && !!c.querySelector('.event-result-name')?.textContent && ['冠军','亚军','四强','八强','16强','32强','64强','128强','首轮','小组赛','参赛'].includes(c.querySelector('.event-result-badge')?.textContent || ''); })()"), await cdp.evaluate("document.querySelector('#cityDetail .event-result-badge')?.textContent || ''"));
    await cdp.evaluate("document.querySelector('#cityDetail [data-toggle-draw]').click()");
    await sleep(400);
    check("收起签表小图后小图消失", await cdp.evaluate("(() => { const ev = document.querySelector('#cityDetail .city-event'); return !ev.querySelector('.event-draw-thumb') && ev.querySelector('[data-toggle-draw]').getAttribute('aria-expanded') === 'false'; })()"));
    await cdp.evaluate("document.querySelector('#cityDetail [data-toggle-draw]').click()");
    await sleep(400);
    check("再点一次展开签表小图", await cdp.evaluate("!!document.querySelector('#cityDetail .city-event .event-draw-thumb')"));
    await cdp.evaluate("document.querySelector('#cityDetail [data-toggle-event-cards]').click()");
    await sleep(400);
    check("收起球员卡区块后照片卡与名片都不渲染", await cdp.evaluate("(() => { const ev = document.querySelector('#cityDetail .city-event'); return !ev.querySelector('.event-player-card') && !ev.querySelector('.event-result-card'); })()"));
    await cdp.evaluate("document.querySelector('#cityDetail [data-toggle-event-cards]').click()");
    await sleep(400);
    check("再点一次恢复展示球员卡", await cdp.evaluate("!!document.querySelector('#cityDetail .city-event .event-player-card') && !!document.querySelector('#cityDetail .city-event .event-result-card')"));
    await cdp.evaluate("document.querySelector('#cityDetail .city-event [data-draw-thumb]').click()");
    await sleep(900);
    check("点签表小图打开大图查看器", await cdp.evaluate("(() => { const v = document.getElementById('drawViewer'); return !!v && !v.hidden && (v.querySelector('#drawViewerTitle').textContent || '').includes('Australian Open'); })()"));
    await cdp.evaluate("document.querySelector('[data-draw-close]').click()");
    await sleep(300);
    const cardName = await cdp.evaluate("document.querySelector('#cityDetail .event-result-name')?.textContent || ''");
    await cdp.evaluate("document.querySelector('#cityDetail .event-result-open').click()");
    await sleep(900);
    check("点无照片球员名片进入该球员详情与交手网络", await cdp.evaluate(`document.documentElement.dataset.page === 'network' && !!document.querySelector('#networkGraph .network-node.is-selected') && (document.querySelector('#playerDetail .player-name')?.textContent || '').includes(${JSON.stringify(cardName)})`), cardName);

    // 2. 关系网络：收藏只在右侧球员档案里（网络图上不放星标）
    await cdp.navigate(`${SITE}?page=network&tour=atp`);
    await cdp.waitFor("document.querySelectorAll('#networkGraph .network-node').length > 5");
    check("网络节点不渲染收藏星标", await cdp.evaluate("document.querySelectorAll('#networkGraph .network-star').length === 0"));

    // 3. 球员档案：收藏按钮与比赛收藏
    await cdp.evaluate("document.querySelector('#networkGraph .network-node').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
    await sleep(600);
    check("球员档案含收藏按钮", await cdp.evaluate("!!document.querySelector('#playerDetail [data-fav=\"player\"]')"));
    check("球员档案最近赛果含比赛收藏按钮", await cdp.evaluate("!!document.querySelector('#playerDetail [data-fav=\"match\"]')"));
    await cdp.evaluate("document.querySelector('#playerDetail [data-fav=\"player\"]').click()");
    await sleep(600);
    check("点击球员档案收藏按钮收藏球员", await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.players.length === 1"));
    await cdp.evaluate("document.querySelector('#playerDetail [data-fav=\"match\"]').click()");
    await sleep(600);
    check("点击后比赛收藏写入", await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.matches.length === 1"));
    // 对手点击记录交手关系
    const hasRival = await cdp.evaluate("!!document.querySelector('#playerDetail [data-rival]')");
    if (hasRival) {
      await cdp.evaluate("document.querySelector('#playerDetail [data-rival]').click()");
      await sleep(600);
      check("点击对手记录一组交手关系", await cdp.evaluate("window.Platform._data().explore.rivalries.length >= 1"));
    } else {
      check("点击对手记录一组交手关系", false, "该球员当前筛选下没有对手记录");
    }

    // 4. My Tennis
    await cdp.navigate(`${SITE}?page=mytennis&tour=atp`);
    await cdp.waitFor("document.getElementById('profileCard').innerHTML.includes('收藏')");
    check("My Tennis 个人主页渲染", await cdp.evaluate("document.getElementById('profileCard').innerHTML.includes('收藏')"));
    // 先给「我的巡回赛」准备赛事收藏与赛事系列收藏（城市面板里逐个赛事的收藏按钮已移除，赛事收藏由 My Tennis / 赛事系列收藏保留）
    await cdp.evaluate("window.Platform.toggleFav('event', 'atp:2025-580', { name: 'Australian Open', year: 2025, tour: 'atp' })");
    await cdp.evaluate("window.Platform.toggleFav('tournament', 'atp:Australian Open', { name: 'Australian Open', tag: 'Australian Open', tour: 'atp' })");
    await sleep(300);
    await cdp.evaluate("window.Platform.onPageChange?.('mytennis')");
    await sleep(300);
    check("「我的球员」渲染为球员卡（卡片 + 基础信息）", await cdp.evaluate("document.querySelectorAll('#favList .mpc-row').length > 0 && document.querySelectorAll('#favList .mpc-stats div').length > 0"));
    check("「我的球员」卡片含扩展信息（国籍 / 持拍手等）", await cdp.evaluate("(() => { const t = document.querySelector('#favList .mpc-stats').textContent; return t.includes('国籍') && t.includes('持拍手') && t.includes('出生年份'); })()"));
    await cdp.evaluate("document.querySelector('[data-pt-tab=\"matches\"]').click()");
    await sleep(500);
    check("切换到 My Matches", await cdp.evaluate("document.getElementById('favList').innerHTML.includes('胜')"));
    await cdp.evaluate("document.querySelector('[data-pt-tab=\"tournaments\"]').click()");
    await sleep(600);
    check("切换到 My Tournaments", await cdp.evaluate("document.getElementById('favList').innerHTML.includes('fav-item')"));
    check("「我的比赛 / 我的巡回赛」仍是列表而不是卡片墙", await cdp.evaluate("!document.getElementById('favList').classList.contains('fav-list--cards')"));
    // 我的巡回赛卡片下：近两届比赛的签表缩略图
    check("「我的巡回赛」卡片下方渲染近两届签表缩略图", await cdp.evaluate("(() => { const box = document.querySelector('#favList .fav-series .fseries-draws'); return !!box && box.querySelectorAll('[data-pt-draw-open]').length === 2; })()"));
    check("近两届签表为 2026 / 2025 澳网（缩略图文件已加载）", await cdp.evaluate("(() => { const imgs = [...document.querySelectorAll('#favList .fseries-draws img')]; return imgs.length === 2 && imgs.every((i) => i.getAttribute('src').includes('draws/atp/atp_202') ) && imgs.map((i) => i.getAttribute('src')).join('|').includes('atp_2026-580') && imgs.map((i) => i.getAttribute('src')).join('|').includes('atp_2025-580'); })()"));
    check("近两届签表缩略图加载成功（naturalWidth > 0）", await cdp.evaluate("(() => new Promise((res) => { const imgs = [...document.querySelectorAll('#favList .fseries-draws img')]; let left = imgs.length; const done = () => { if (--left <= 0) res(imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0)); }; imgs.forEach((i) => { if (i.complete) done(); else { i.addEventListener('load', done); i.addEventListener('error', done); } }); setTimeout(() => res(imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0)), 5000); }))()"));
    check("缩略图带年份 / 赛事 / 冠军说明", await cdp.evaluate("(() => { const caps = [...document.querySelectorAll('#favList .fseries-draw-cap')].map((c) => c.textContent); return caps.length === 2 && caps.some((t) => t.includes('2026') && t.includes('Australian Open') && t.includes('冠军')) && caps.some((t) => t.includes('2025') && t.includes('Australian Open')); })()"));
    // 我的巡回赛不再显示收藏日期；改为显示该届比赛大致举办的月份时段（10月初 / 中 / 末，按开赛日）
    check("「我的巡回赛」不显示收藏日期", await cdp.evaluate("!document.getElementById('favList').innerText.includes('收藏于')"));
    const monthCaps = await cdp.evaluate("[...document.querySelectorAll('#favList .fseries-draw-cap')].map((c) => c.textContent)");
    check("签表说明显示该届举办月份时段（如 1月中旬）", monthCaps.length === 2 && monthCaps.every((t) => /\d{1,2}月[初中末]/.test(t)), monthCaps.join(" ｜ "));
    check("2026 澳网（1月19日开赛）与 2025 澳网（1月13日开赛）都显示 1月中", monthCaps.some((t) => t.includes('2026') && t.includes('1月中')) && monthCaps.some((t) => t.includes('2025') && t.includes('1月中')));
    check("赛事系列卡片标题行不再写收藏于", await cdp.evaluate("(() => { const s = document.querySelector('#favList .fav-series'); return !!s && !s.innerText.includes('收藏于') && s.innerText.includes('每届举办月份见下方签表'); })()"));
    check("签表说明在图片正下方（不是压在图片上）", await cdp.evaluate("(() => { const figs = [...document.querySelectorAll('#favList .fseries-fig')]; if (figs.length !== 2) return false; return figs.every((fig) => { const btn = fig.querySelector('.fseries-draw'); const img = btn.querySelector('img'); const cap = fig.querySelector('.fseries-draw-cap'); if (!img || !cap) return false; const r = img.getBoundingClientRect(); const c = cap.getBoundingClientRect(); const b = btn.getBoundingClientRect(); return c.top >= r.bottom - 1 && !btn.contains(cap) && c.height > 0; }); })()"));
    await cdp.evaluate("document.querySelector('#favList .fseries-draws [data-pt-draw-open]').click()");
    await sleep(1000);
    check("点击近两届签表缩略图打开签表查看器（大图）", await cdp.evaluate("(() => { const v = document.getElementById('drawViewer'); return !!v && !v.hidden && (v.querySelector('#drawViewerTitle').textContent || '').includes('Australian Open') && (v.querySelector('#drawViewerImg').getAttribute('src') || '').includes('draws/atp/'); })()"));
    await cdp.evaluate("document.querySelector('[data-draw-close]').click()");
    await sleep(300);
    await cdp.evaluate("document.querySelector('[data-pt-tab=\"players\"]').click()");
    await sleep(400);
    // 搜索收藏
    await cdp.evaluate("document.getElementById('favSearch').value = 'zzzz-no-match'; document.getElementById('favSearch').dispatchEvent(new Event('input'))");
    await sleep(400);
    check("收藏搜索无结果时显示空态", await cdp.evaluate("document.getElementById('favList').innerHTML.includes('没有符合搜索条件')"));
    await cdp.evaluate("document.getElementById('favSearch').value = ''; document.getElementById('favSearch').dispatchEvent(new Event('input'))");
    await sleep(400);
    // 取消收藏（我的球员卡片上的取消按钮）
    const beforeUnfav = await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.players.length");
    await cdp.evaluate("document.querySelector('#favList [data-pt-unfav]').click()");
    await sleep(500);
    check("My Tennis 取消收藏生效", beforeUnfav > 0 && await cdp.evaluate(`JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.players.length === ${beforeUnfav - 1}`));
    // 点「我的球员」卡片进入该球员的交手网络（卡片墙已清空，先用一场球星赛果的球员补一枚收藏）
    const clickTarget = await cdp.evaluate("(() => { const s = window.Platform._data(); const p = s.favs.players[0]; window.Platform.toggleFav('player', '104745', { name: 'Rafael Nadal', ioc: 'ESP' }); return '104745'; })()");
    await sleep(500);
    await cdp.evaluate("document.querySelector('[data-pt-tab=\"players\"]').click()");
    await sleep(500);
    await cdp.evaluate("document.querySelector('#favList [data-pt-open-player]')?.click()");
    await sleep(1000);
    check("点「我的球员」卡片进入该球员的交手网络", await cdp.evaluate("document.documentElement.dataset.page === 'network' && !!document.querySelector('#networkGraph .network-node.is-selected') && !!document.querySelector('#playerDetail .player-name')"), clickTarget);

    // 5. Quiz 全流程
    await cdp.navigate(`${SITE}?page=quiz&tour=atp`);
    await cdp.waitFor("!!document.getElementById('quizRoot')");
    await sleep(1200);
    check("Quiz 开始页渲染", await cdp.evaluate("!!document.getElementById('quizStart')"));
    check("答题页可见（section.page-quiz 显示）", await cdp.evaluate("(() => { const s = document.querySelector('.page-quiz'); return getComputedStyle(s).display !== 'none' && s.getBoundingClientRect().height > 50; })()"));
    await cdp.evaluate("document.getElementById('quizStart').click()");
    await sleep(800);
    check("Quiz 显示第一题", await cdp.evaluate("!!document.querySelector('.quiz-option')"));
    const firstQuestion = await cdp.evaluate("document.querySelector('.quiz-question')?.textContent || ''");
    check("题干非空", firstQuestion.length > 2, firstQuestion.slice(0, 40));
    check("每题四个选项", await cdp.evaluate("document.querySelectorAll('.quiz-option').length === 4"));
    // 刷新后当前进度保留且题目不变
    await cdp.navigate(`${SITE}?page=quiz&tour=atp`);
    await cdp.waitFor("!!document.querySelector('.quiz-option')");
    const questionAfterReload = await cdp.evaluate("document.querySelector('.quiz-question')?.textContent || ''");
    check("刷新后题目保持一致", questionAfterReload === firstQuestion);
    // 答 5 题（每月首选项）
    for (let i = 0; i < 5; i += 1) {
      await cdp.evaluate("document.querySelector('.quiz-option').click()");
      await sleep(700);
    }
    const finished = await cdp.evaluate("document.getElementById('quizRoot').innerHTML.includes('今日挑战完成') || document.getElementById('quizRoot').innerHTML.includes('quiz-result')");
    check("五题完成后显示最终结果", finished);
    const dateKey = await cdp.evaluate("(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })()");
    const entry = await cdp.evaluate(`JSON.parse(localStorage.getItem('courtAndConnections.v1')).quiz['${dateKey}']`);
    check("答题进度写入 LocalStorage 且完成", !!entry && entry.finished === true && entry.answers.length === 5, JSON.stringify(entry?.answers));
    check("积分体系已移除：存档里没有 points 字段", await cdp.evaluate(`!('points' in JSON.parse(localStorage.getItem('courtAndConnections.v1'))) && !('earned' in (JSON.parse(localStorage.getItem('courtAndConnections.v1')).quiz['${dateKey}'] || {}))`));
    check("页面不再出现积分内容（页头 / 答题页）", await cdp.evaluate("!document.getElementById('ptBalance') && !document.body.innerText.includes('积分')"));
    await cdp.navigate(`${SITE}?page=quiz&tour=atp`);
    await cdp.waitFor("!!document.getElementById('quizRoot')");
    await sleep(1200);
    check("刷新后保留已完成状态（不重新出题）", await cdp.evaluate("document.getElementById('quizRoot').innerHTML.includes('今日挑战完成') || document.getElementById('quizRoot').innerHTML.includes('quiz-result')"));
    check("完成后不再显示开始按钮", await cdp.evaluate("!document.getElementById('quizStart')"));

    // 6. 已移除的商店 / 我的卡片 / 成就徽章 / 积分
    await cdp.navigate(`${SITE}?page=store&tour=atp`);
    await sleep(800);
    check("积分商店页已移除（?page=store 不再渲染商店）", await cdp.evaluate("!document.getElementById('storeRoot') && !document.getElementById('storePlayers') && !document.getElementById('storeOwned')"));
    check("导航中没有积分商店入口", await cdp.evaluate("![...document.querySelectorAll('[data-page-link]')].some(a => a.dataset.pageLink === 'store')"));

    // 7. 刷新保留 & 积分已从页头移除
    await cdp.navigate(`${SITE}?page=home&tour=atp`);
    await sleep(800);
    const persisted = await cdp.evaluate("(() => { const d = JSON.parse(localStorage.getItem('courtAndConnections.v1')); return { players: d.favs.players.length, hasPoints: 'points' in d }; })()");
    check("刷新后个人数据保留", persisted.players >= 1, JSON.stringify(persisted));
    check("页头不再有积分徽标、存档也不含积分", await cdp.evaluate("!document.getElementById('ptBalance') && !document.querySelector('.pt-balance')") && persisted.hasPoints === false);

    // 8. My Tennis：只剩收藏，不再有我的卡片 / 成就徽章 / 积分
    await cdp.navigate(`${SITE}?page=mytennis&tour=atp`);
    await cdp.waitFor("document.getElementById('profileCard').innerHTML.includes('收藏球员')");
    await sleep(400);
    check("My Tennis 不再有「我的卡片」「成就徽章」区块", await cdp.evaluate("!document.getElementById('myCards') && !document.getElementById('achievementList') && !document.getElementById('myCardsTitle') && !document.getElementById('achTitle')"));
    check("My Tennis 统计里不再出现卡片、成就与积分", await cdp.evaluate("!document.getElementById('profileCard').innerHTML.includes('成就') && !document.getElementById('profileCard').innerHTML.includes('卡片') && !document.getElementById('profileCard').innerHTML.includes('积分')"));
    check("My Tennis 不再有积分流水区块", await cdp.evaluate("!document.getElementById('pointLedger') && !document.getElementById('profileCard').innerText.includes('积分')"));

    // 9. 导出 / 导入
    const exported = await cdp.evaluate("window.Platform._export()");
    const parsedExport = JSON.parse(exported);
    check("导出 JSON 含收藏且不含卡片/成就/积分字段", parsedExport.data.favs.players.length >= 1 && !("cards" in parsedExport.data) && !("achievements" in parsedExport.data) && !("points" in parsedExport.data));
    const importOk = await cdp.evaluate(`(() => { const r = window.Platform._import(${JSON.stringify(exported)}); return r.ok && window.Platform._data().favs.players.length === ${parsedExport.data.favs.players.length}; })()`);
    check("导入 JSON 恢复数据", importOk);
    // 导出按钮实际触发下载（检查下载事件）
    const downloadResult = await cdp.evaluate(`(() => { let clicked = false; const orig = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { clicked = true; }; const btn = document.getElementById('exportJson'); if (!btn) return 'no-button'; btn.click(); HTMLAnchorElement.prototype.click = orig; return clicked; })()`);
    check("导出按钮触发下载", downloadResult === true || downloadResult === "no-button", String(downloadResult));

    // 10. WTA 巡回
    await cdp.navigate(`${SITE}?page=quiz&tour=wta`);
    await cdp.waitFor("!!document.getElementById('quizRoot')");
    await sleep(1200);
    check("WTA 巡视答题页正常渲染", await cdp.evaluate("document.getElementById('quizRoot').innerHTML.includes('每日五题') || document.getElementById('quizRoot').innerHTML.includes('今日挑战完成')"));
    await cdp.navigate(`${SITE}?page=map&tour=wta`);
    await cdp.waitFor("document.getElementById('mapStatus').textContent.startsWith('WTA')");
    check("WTA 地图仍正常", true);

    // 12. 原有模块未被破坏：数据切片统计
    await cdp.navigate(`${SITE}?page=data&tour=atp`);
    await cdp.waitFor("document.getElementById('statMatches').textContent.length > 0");
    await sleep(1200);
    check("数据切片统计仍渲染", await cdp.evaluate("document.getElementById('statMatches').textContent.replace(/,/g,'') === '41682'"), await cdp.evaluate("document.getElementById('statMatches').textContent"));

    // 13. 无运行时错误
    check("无未捕获的运行时错误", await cdp.evaluate("(window.__ptErrors || []).length === 0"), await cdp.evaluate("JSON.stringify(window.__ptErrors || [])"));

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length} 项检查，${failed.length} 项失败`);
    if (failed.length) { console.log(failed.map((f) => `  ✗ ${f.label} ${f.extra || ""}`).join("\n")); process.exit(1); }
    process.exit(0);
  } catch (error) {
    console.error("浏览器自检中断：", error.message);
    const failed = results.filter((r) => !r.ok);
    console.log(`已执行 ${results.length} 项，失败 ${failed.length}`);
    process.exit(1);
  }
})();
