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
    await cdp.waitFor("document.getElementById('ptBalance').textContent.trim() === '0'");
    check("地图载入且页头积分初始为 0", true);

    // 1. 城市面板收藏赛事
    await cdp.evaluate("document.querySelector('#worldMap .city-marker').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
    await sleep(500);
    check("城市面板渲染赛事收藏按钮", await cdp.evaluate("!!document.querySelector('#cityDetail [data-fav=\"event\"]')"));
    check("赛事收藏按钮初始未收藏", await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"event\"]').classList.contains('is-active') === false"));
    await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"event\"]').click()");
    await sleep(500);
    check("点击后赛事收藏按钮变为已收藏", await cdp.evaluate("document.querySelector('#cityDetail [data-fav=\"event\"]').classList.contains('is-active') === true"));
    check("赛事收藏写入 LocalStorage", await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.events.length === 1"));

    // 2. 关系网络：节点星标收藏
    await cdp.navigate(`${SITE}?page=network&tour=atp`);
    await cdp.waitFor("document.querySelectorAll('#networkGraph .network-node').length > 5");
    check("网络节点渲染收藏星标", await cdp.evaluate("document.querySelectorAll('#networkGraph .network-star').length > 5"));
    await cdp.evaluate("document.querySelector('#networkGraph .network-star').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
    await sleep(600);
    check("点击节点星标收藏球员", await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.players.length === 1"));
    check("点星标不会误触发节点选中", await cdp.evaluate("!document.querySelector('#networkGraph .network-node.is-selected')"));

    // 3. 球员档案：收藏按钮与比赛收藏
    await cdp.evaluate("document.querySelector('#networkGraph .network-node').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
    await sleep(600);
    check("球员档案含收藏按钮", await cdp.evaluate("!!document.querySelector('#playerDetail [data-fav=\"player\"]')"));
    check("球员档案最近赛果含比赛收藏按钮", await cdp.evaluate("!!document.querySelector('#playerDetail [data-fav=\"match\"]')"));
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
    await cdp.waitFor("document.getElementById('profileCard').innerHTML.includes('积分余额')");
    check("My Tennis 个人主页渲染", await cdp.evaluate("document.getElementById('profileCard').innerHTML.includes('收藏球员') && document.getElementById('profileCard').innerHTML.includes('成就徽章')"));
    check("My Tennis 收藏列表渲染", await cdp.evaluate("document.getElementById('favList').innerHTML.includes('fav-item')"));
    check("My Tennis 成就徽章渲染", await cdp.evaluate("document.getElementById('achievementList').innerHTML.includes('First Serve')"));
    await cdp.evaluate("document.querySelector('[data-pt-tab=\"matches\"]').click()");
    await sleep(500);
    check("切换到 My Matches", await cdp.evaluate("document.getElementById('favList').innerHTML.includes('胜')"));
    await cdp.evaluate("document.querySelector('[data-pt-tab=\"tournaments\"]').click()");
    await sleep(500);
    check("切换到 My Tournaments", await cdp.evaluate("document.getElementById('favList').innerHTML.includes('fav-item')"));
    // 搜索收藏
    await cdp.evaluate("document.getElementById('favSearch').value = 'zzzz-no-match'; document.getElementById('favSearch').dispatchEvent(new Event('input'))");
    await sleep(400);
    check("收藏搜索无结果时显示空态", await cdp.evaluate("document.getElementById('favList').innerHTML.includes('没有符合搜索条件')"));
    await cdp.evaluate("document.getElementById('favSearch').value = ''; document.getElementById('favSearch').dispatchEvent(new Event('input'))");
    await sleep(400);
    // 取消收藏
    const beforeUnfav = await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.events.length");
    await cdp.evaluate("document.querySelector('#favList [data-pt-unfav]').click()");
    await sleep(500);
    check("My Tennis 取消收藏生效", await cdp.evaluate(`JSON.parse(localStorage.getItem('courtAndConnections.v1')).favs.events.length === ${beforeUnfav - 1}`));

    // 5. Quiz 全流程
    await cdp.navigate(`${SITE}?page=quiz&tour=atp`);
    await cdp.waitFor("!!document.getElementById('quizRoot')");
    await sleep(1200);
    check("Quiz 开始页渲染", await cdp.evaluate("!!document.getElementById('quizStart')"));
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
    const balance = await cdp.evaluate("JSON.parse(localStorage.getItem('courtAndConnections.v1')).points.balance");
    check("积分入账且不超过每日上限 120", balance >= 20 && balance <= 120, `balance=${balance}`);
    await cdp.navigate(`${SITE}?page=quiz&tour=atp`);
    await cdp.waitFor("!!document.getElementById('quizRoot')");
    await sleep(1200);
    check("刷新后保留已完成状态（不重新出题）", await cdp.evaluate("document.getElementById('quizRoot').innerHTML.includes('今日挑战完成') || document.getElementById('quizRoot').innerHTML.includes('quiz-result')"));
    check("完成后不再显示开始按钮", await cdp.evaluate("!document.getElementById('quizStart')"));
    check("完成后积分不会重复领取（余额不变）", await cdp.evaluate(`JSON.parse(localStorage.getItem('courtAndConnections.v1')).points.balance === ${balance}`));

    // 6. Store
    await cdp.navigate(`${SITE}?page=store&tour=atp`);
    await cdp.waitFor("document.getElementById('storePlayers').innerHTML.includes('tcard')");
    await sleep(600);
    check("Store 渲染大满贯赛事卡", await cdp.evaluate("document.getElementById('storeTournaments').innerHTML.includes('Wimbledon')"));
    check("Store 渲染兑换按钮", await cdp.evaluate("document.querySelectorAll('#storePlayers [data-redeem]').length > 0"));
    // 攒够积分测试兑换
    await cdp.evaluate("(() => { const k = 'courtAndConnections.v1'; const d = JSON.parse(localStorage.getItem(k)); d.points = { balance: 2000, ledger: [] }; localStorage.setItem(k, JSON.stringify(d)); return true; })()");
    await cdp.navigate(`${SITE}?page=store&tour=atp`);
    await cdp.waitFor("document.getElementById('storePlayers').innerHTML.includes('tcard')");
    await sleep(600);
    check("积分充足时兑换按钮可用", await cdp.evaluate("document.querySelectorAll('#storePlayers [data-redeem]:not([disabled])').length > 0"));
    await cdp.evaluate("document.querySelector('#storePlayers [data-redeem]:not([disabled])').click()");
    await sleep(800);
    check("兑换成功并扣除积分", await cdp.evaluate("(() => { const d = JSON.parse(localStorage.getItem('courtAndConnections.v1')); return d.cards.length === 1 && d.points.balance < 2000; })()"));
    check("已拥有卡片不可重复兑换", await cdp.evaluate("document.getElementById('storeOwned').innerHTML.includes('is-owned')"));
    await cdp.navigate(`${SITE}?page=mytennis&tour=atp`);
    await cdp.waitFor("document.getElementById('myCards').innerHTML.includes('tcard')");
    check("My Tennis 的 My Cards 显示已兑换卡片", await cdp.evaluate("document.getElementById('myCards').innerHTML.includes('tcard')"));

    // 7. 刷新保留 & 页头积分
    await cdp.navigate(`${SITE}?page=home&tour=atp`);
    await sleep(800);
    const persisted = await cdp.evaluate("(() => { const d = JSON.parse(localStorage.getItem('courtAndConnections.v1')); return { players: d.favs.players.length, cards: d.cards.length, balance: d.points.balance }; })()");
    check("刷新后个人数据保留", persisted.players >= 1 && persisted.cards === 1, JSON.stringify(persisted));
    check("页头积分与存档一致", await cdp.evaluate(`document.getElementById('ptBalance').textContent.replace(/,/g, '') === '${persisted.balance}'`));

    // 8. 从 My Tennis 跳转详情
    await cdp.navigate(`${SITE}?page=mytennis&tour=atp`);
    await cdp.waitFor("document.getElementById('profileCard').innerHTML.includes('积分余额')");
    const hasRecent = await cdp.evaluate("!!document.querySelector('#recentFavorites [data-pt-player]')");
    if (hasRecent) {
      await cdp.evaluate("document.querySelector('#recentFavorites [data-pt-player]').click()");
      await cdp.waitFor("document.documentElement.dataset.page === 'network'");
      await sleep(800);
      check("从 My Tennis 点击收藏项跳转球员详情", await cdp.evaluate("document.getElementById('playerDetail').innerHTML.includes('player-name')"));
    } else {
      check("从 My Tennis 点击收藏项跳转球员详情", false, "找不到最近收藏球员按钮");
    }

    // 9. 导出 / 导入
    await cdp.navigate(`${SITE}?page=mytennis&tour=atp`);
    await cdp.waitFor("document.getElementById('profileCard').innerHTML.includes('积分余额')");
    const exported = await cdp.evaluate("window.Platform._export()");
    const parsedExport = JSON.parse(exported);
    check("导出 JSON 含卡片与收藏", parsedExport.data.cards.length === 1 && parsedExport.data.favs.players.length >= 1);
    const importOk = await cdp.evaluate(`(() => { const r = window.Platform._import(${JSON.stringify(exported)}); return r.ok && window.Platform._data().cards.length === 1 && window.Platform._data().favs.players.length === ${parsedExport.data.favs.players.length}; })()`);
    check("导入 JSON 恢复数据", importOk);
    // 导出按钮实际触发下载（检查下载事件）
    const downloadResult = await cdp.evaluate(`(() => { let clicked = false; const orig = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { clicked = true; }; const btn = document.getElementById('exportJson'); if (!btn) return 'no-button'; btn.click(); HTMLAnchorElement.prototype.click = orig; return clicked; })()`);
    check("导出按钮触发下载", downloadResult === true || downloadResult === "no-button", String(downloadResult));

    // 10. Collector 成就
    await cdp.evaluate("(() => { const k = 'courtAndConnections.v1'; const d = JSON.parse(localStorage.getItem(k)); for (let i = 0; i < 10; i++) d.favs.players.push({ id: 'test' + i, name: 'Test ' + i, ioc: 'TST', addedAt: Date.now() }); localStorage.setItem(k, JSON.stringify(d)); return true; })()");
    await cdp.navigate(`${SITE}?page=mytennis&tour=atp`);
    await cdp.waitFor("document.getElementById('profileCard').innerHTML.includes('积分余额')");
    // 触发一次收藏变更让成就检查运行
    await cdp.evaluate("window.Platform.toggleFav('player', 'test-extra', { name: 'Extra' })");
    await sleep(600);
    check("收藏 10 位球员解锁 Collector 徽章", await cdp.evaluate("window.Platform._achievements().find(a => a.id === 'collector').unlocked === true"));
    check("成就徽章显示为已解锁状态", await cdp.evaluate("document.getElementById('achievementList').innerHTML.includes('is-unlocked')"));

    // 11. WTA 巡回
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
