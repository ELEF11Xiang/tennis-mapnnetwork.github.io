// 截图：用 CDP 打开页面、可选执行 JS，再保存整页截图。
// 用法：node scripts/shoot.js <url> <out.png> [width] [height] [waitMs] [jsExpr]
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const [urlArg, out, widthArg, heightArg, waitArg, jsExpr] = process.argv.slice(2);
const PORT = 9350;
const width = Number(widthArg || 1440);
const height = Number(heightArg || 1000);
const waitMs = Number(waitArg || 4000);
const url = urlArg.startsWith("http") ? urlArg : pathToFileURL(path.resolve(urlArg)).href;

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const target = list.find((t) => t.type === "page") || list[0];
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description || "");
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") errors.push(msg.params.entry.text);
  });
  await new Promise((r) => ws.addEventListener("open", r));
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url });
  await new Promise((r) => setTimeout(r, waitMs));
  if (jsExpr) {
    await send("Runtime.evaluate", { expression: jsExpr, awaitPromise: true });
    await new Promise((r) => setTimeout(r, 2000));
  }
  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  fs.writeFileSync(out, Buffer.from(shot.data, "base64"));
  console.log("saved", out, "| errors:", errors.length ? errors.slice(0, 3) : "none");
  ws.close();
  process.exit(0);
}
main().catch((e) => { console.error(e.message || e); process.exit(1); });
