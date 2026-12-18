// 通过 CDP 在指定页面执行一个表达式，便于调试。
// 用法：node scripts/cdp-eval.js "http://localhost:8010/index.html?page=mytennis" "document.title" [CDP端口]
const http = require("http");
const url = process.argv[2];
const expression = process.argv[3];
const port = Number(process.argv[4] || process.env.CDP_PORT || 9226);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJson(u) {
  return new Promise((resolve, reject) => {
    http.get(u, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve(JSON.parse(b))); }).on("error", reject);
  });
}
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
  await send("Page.navigate", { url }, sessionId);
  await sleep(Number(process.env.WAIT_MS || 3000));
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) console.log("EXCEPTION:", r.exceptionDetails.text, r.exceptionDetails.exception?.description || "");
  else console.log(JSON.stringify(r.result.value, null, 2));
  await send("Target.closeTarget", { targetId });
  process.exit(0);
})();
