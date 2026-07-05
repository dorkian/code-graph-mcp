// MCP smoke test (spec D2): spawn the real server binary, speak JSON-RPC over
// stdio, verify initialize, tools/list (7 tools), and a real tools/call.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "cgm-smoke-"));
fs.cpSync(path.join(__dirname, "fixture"), fixture, { recursive: true });

const server = spawn("node", [path.join(__dirname, "..", "bin", "code-graph-mcp.js"), "--repo", fixture], {
  stdio: ["pipe", "pipe", "pipe"],
});

let buf = "";
const pending = new Map();
server.stdout.on("data", (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    } catch { /* partial */ }
  }
});

let nextId = 1;
function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout: ${method}`)); } }, 15000);
  });
}
function notify(method, params = {}) {
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log(`  ok  ${label}`); }
  else { failed++; console.error(`FAIL  ${label}`); }
}

try {
  console.log("\n[mcp-smoke] JSON-RPC over stdio against real binary");
  const init = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "smoke-test", version: "0.0.0" },
  });
  ok(init.result?.serverInfo?.name === "code-graph-mcp", "D2 initialize returns server info");
  notify("notifications/initialized");

  const list = await rpc("tools/list");
  const names = (list.result?.tools ?? []).map((t) => t.name).sort();
  const expected = ["find_component_relations", "impact_of_change", "map_frontend_to_backend", "reindex", "repo_summary", "search_symbols", "visualize_graph"];
  ok(JSON.stringify(names) === JSON.stringify(expected), `D2 tools/list shows all 7 tools — got: ${names.join(", ")}`);

  const call = await rpc("tools/call", { name: "map_frontend_to_backend", arguments: { name: "LoginPage" } });
  const textOut = call.result?.content?.[0]?.text ?? "";
  ok(textOut.includes("LoginPage") && textOut.includes("POST /api/auth/login") && textOut.includes("auth.login"),
    `D2 map_frontend_to_backend returns login FE->BE chain — got: ${textOut.split("\n")[0]}`);

  const viz = await rpc("tools/call", { name: "visualize_graph", arguments: { name: "App" } });
  ok((viz.result?.content?.[0]?.text ?? "").startsWith("graph LR"), "D2 visualize_graph returns mermaid over MCP");
} catch (e) {
  failed++;
  console.error("FAIL  smoke test error:", e.message);
} finally {
  server.kill();
  fs.rmSync(fixture, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
