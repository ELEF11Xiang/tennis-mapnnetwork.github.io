// 移动端 / 桌面端渲染检查：设置视口后检查横向溢出并可选截图。
// 用法：node scripts/cdp-shot.js "http://localhost:8010/index.html?page=mytennis" 390 844 [截图路径] [CDP端口]
const http = require("http");
const fs = require("fs");
const url = process.argv[2];
const width = Number(process.argv[3] || 390);
const height = Number(process.argv[4] || 844);
const shot = process.argv[5] || "";
const port = Number(process.argv[6] || process.env.CDP_PORT || 9226);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (u) => new Promise((resolve, reject) => {
  http.get(u, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve(JSON.parse(b))); }).on("error", reject);
});
(async () => {
  const version = await getJson(`http://127.0.0.1:${port}/json/version`);
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r); ws.addEventListener("error", j); });
  let next = 0; const pending = new Map();
  ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width < 800 }, sessionId);
  await send("Page.navigate", { url }, sessionId);
  await sleep(Number(process.env.WAIT_MS || 3500));
  const overflow = await send("Runtime.evaluate", {
    expression: `JSON.stringify({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      page: document.documentElement.dataset.page,
      errors: window.__ptErrors || []
    })`, returnByValue: true
  }, sessionId);
  if (overflow.exceptionDetails) console.log("EXCEPTION", overflow.exceptionDetails.text);
  else console.log(overflow.result.value);
  if (shot) {
    const png = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sessionId);
    fs.writeFileSync(shot, Buffer.from(png.data, "base64"));
    console.log("shot:", shot);
  }
  await send("Target.closeTarget", { targetId });
  process.exit(0);
})();
