// HTTP smoke test (spec D4/E8): start the server in --http mode with a token,
// speak MCP over real HTTP, verify auth in both accepted forms and the 401 path.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "cgm-http-"));
fs.cpSync(path.join(__dirname, "fixture"), fixture, { recursive: true });

const PORT = 3897, TOKEN = "s3cret-test-token";
const server = spawn("node", [path.join(__dirname, "..", "bin", "code-graph-mcp.js"),
  "--repo", fixture, "--http", "--port", String(PORT), "--auth-token", TOKEN]);

let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log(`  ok  ${label}`); }
  else { failed++; console.error(`FAIL  ${label}`); }
}

await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("server didn't start")), 15000);
  server.stderr.on("data", (d) => { if (d.toString().includes("ready (streamable http)")) { clearTimeout(t); resolve(); } });
});

const base = `http://127.0.0.1:${PORT}`;
const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
async function rpc(url, method, params = {}, extraHeaders = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { ...headers, ...extraHeaders },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (res.status === 401) return { status: 401 };
  const text = await res.text();
  // streamable http may answer as SSE ("event: message\ndata: {...}") or plain JSON
  const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
  return { status: res.status, body: JSON.parse(dataLine ? dataLine.slice(6) : text) };
}
const initParams = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "http-smoke", version: "0" } };

try {
  console.log("\n[http-smoke] Streamable HTTP + auth");

  // E8: missing token -> 401
  const noAuth = await rpc(`${base}/mcp`, "initialize", initParams);
  ok(noAuth.status === 401, "E8 no token -> 401");
  const badAuth = await rpc(`${base}/mcp/wrong-token`, "initialize", initParams);
  ok(badAuth.status === 401, "E8 wrong path token -> 401");

  // R8.3: token via URL path (Claude.ai custom connector style)
  const viaPath = await rpc(`${base}/mcp/${TOKEN}`, "initialize", initParams);
  ok(viaPath.status === 200 && viaPath.body.result?.serverInfo?.name === "code-graph-mcp", "R8.3 token in URL path accepted (connector-style)");

  // R8.3: token via Authorization header
  const auth = { authorization: `Bearer ${TOKEN}` };
  const viaHeader = await rpc(`${base}/mcp`, "initialize", initParams, auth);
  ok(viaHeader.status === 200, "R8.3 Bearer header accepted");

  // R8.1/R8.2: tools work over HTTP from the shared in-memory graph
  const list = await rpc(`${base}/mcp/${TOKEN}`, "tools/list");
  const names = (list.body?.result?.tools ?? []).map((t) => t.name);
  ok(names.length === 7 && names.includes("map_frontend_to_backend"), `D4 tools/list over HTTP shows 7 tools`);
  const call = await rpc(`${base}/mcp/${TOKEN}`, "tools/call", { name: "map_frontend_to_backend", arguments: { name: "LoginPage" } });
  const textOut = call.body?.result?.content?.[0]?.text ?? "";
  ok(textOut.includes("auth.login"), `D4 tools/call over HTTP returns FE->BE chain — ${textOut.split("\n")[0]}`);
} catch (e) {
  failed++;
  console.error("FAIL  http smoke error:", e.message);
} finally {
  server.kill();
  fs.rmSync(fixture, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
