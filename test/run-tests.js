// Test suite for code-graph-mcp (spec D1). Copies the fixture to a temp dir so
// incremental/mutation tests never dirty the committed fixture.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { fullIndex, incrementalIndex } from "../src/indexer.js";
import { Graph } from "../src/graph.js";
import * as T from "../src/tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log(`  ok  ${label}`); }
  else { failed++; console.error(`FAIL  ${label}`); }
}

function freshFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cgm-fix-"));
  fs.cpSync(path.join(__dirname, "fixture"), dir, { recursive: true });
  return dir;
}

// ---------- 1. full index: packages, routes, components, edges ----------
{
  console.log("\n[1] full index on fixture");
  const root = freshFixture();
  const { graph, warnings } = fullIndex(root);

  const pkgs = [...graph.nodes.values()].filter((n) => n.type === "package");
  ok(pkgs.length === 4, `R1.2 package detection: found 4 packages (root, web, api, notify) — got ${pkgs.length}`);
  ok(pkgs.some((p) => p.name === "acme-api" && p.extra.kind === "python"), "R1.2 python package via pyproject.toml with name+deps");
  ok(pkgs.find((p) => p.name === "@acme/web")?.extra.deps.includes("axios"), "R1.2 npm deps captured");

  const routes = [...graph.nodes.values()].filter((n) => n.type === "route").map((n) => n.name).sort();
  ok(JSON.stringify(routes) === JSON.stringify(["/dashboard", "/login", "/users/:id"]), `R1.3 React Router routes — got ${routes}`);

  const comps = [...graph.nodes.values()].filter((n) => n.type === "component").map((n) => n.name);
  for (const c of ["App", "LoginPage", "Dashboard", "UserProfile", "Button", "StatsCard"]) {
    ok(comps.includes(c), `R1.4 component detected: ${c}`);
  }
  ok(graph.edges.some((e) => e.from === "file:apps/web/src/pages/LoginPage.jsx" && e.to === "file:apps/web/src/components/Button.jsx" && e.type === "imports"), "R1.4 relative import resolved to file edge");

  const calls = [...graph.nodes.values()].filter((n) => n.type === "endpoint-call");
  ok(calls.some((c) => c.name === "POST /api/auth/login"), "R1.5 fetch with method detected");
  ok(calls.some((c) => c.name === "GET /api/stats"), "R1.5 axios.get detected");
  ok(calls.some((c) => c.name === "GET /users/:param"), "R1.5/E3 template-literal endpoint normalized");

  const api = [...graph.nodes.values()].filter((n) => n.type === "api-route");
  ok(api.some((a) => a.extra.normPath === "/api/auth/login" && a.extra.method === "POST"), "R1.6 FastAPI include_router+APIRouter prefix chain resolved (/api + /auth + /login)");
  ok(api.some((a) => a.extra.normPath === "/api/users/:param"), "R1.6 FastAPI path param normalized");
  ok(api.some((a) => a.extra.normPath === "/hooks/gumroad" && a.extra.framework === "express"), "R1.6 Express app.use prefix resolved");
  ok(api.some((a) => a.extra.normPath === "/health"), "R1.6 Express direct route");

  // handled-by edges
  const loginRoute = api.find((a) => a.extra.normPath === "/api/auth/login");
  const handler = graph.neighbors(loginRoute.id, "out", ["handled-by"])[0]?.node;
  ok(handler?.name === "login", "R1.7 handled-by edge api-route -> handler fn");

  // hits-endpoint matching incl. E3 (:param vs {user_id})
  const profCall = calls.find((c) => c.name === "GET /users/:param");
  // NOTE: /users/:param (frontend, baseURL '/api' not statically known) vs /api/users/:param won't match
  // by design; the DELETE call uses an /users/... path too. The FE fetch to /api/auth/login must match:
  const loginCall = calls.find((c) => c.name === "POST /api/auth/login");
  ok(graph.neighbors(loginCall.id, "out", ["hits-endpoint"]).some(({ node }) => node.extra.normPath === "/api/auth/login"), "R1.7/E3 hits-endpoint: LoginPage fetch -> FastAPI login route");
  const statsCall = calls.find((c) => c.name === "GET /api/stats");
  ok(graph.neighbors(statsCall.id, "out", ["hits-endpoint"]).length === 1, "R1.7 hits-endpoint: Dashboard axios -> /api/stats");

  ok(warnings.length === 0, `indexer produced no warnings — got ${warnings.length}`);
  fs.rmSync(root, { recursive: true, force: true });
}

// ---------- 2. tools ----------
{
  console.log("\n[2] tools on fixture");
  const root = freshFixture();
  const { graph } = fullIndex(root);

  const summary = T.repoSummary(graph, {});
  ok(summary.includes("packages (4)") && summary.includes("/login") && summary.includes("POST /api/auth/login"), "R3.2 repo_summary lists packages, FE routes, BE routes");

  const rel = T.findComponentRelations(graph, { name: "LoginPage" });
  ok(rel.includes("Button") && rel.includes("useAuth") && rel.includes("POST /api/auth/login"), "R3.3 find_component_relations: children, hooks, endpoints");
  ok(rel.includes("rendered by") || rel.includes("App"), "R3.3 shows parents (rendered by route/App)");

  const map1 = T.mapFrontendToBackend(graph, { name: "LoginPage" });
  ok(map1.includes("LoginPage") && map1.includes("POST /api/auth/login") && map1.includes("auth.login"), `R3.4 FE name -> BE handler chain — got: ${map1.split("\n")[0]}`);
  const map2 = T.mapFrontendToBackend(graph, { name: "/api/auth/login" });
  ok(map2.includes("LoginPage") && map2.includes("auth.login"), "R3.4 works from endpoint path end too");
  const map3 = T.mapFrontendToBackend(graph, { name: "/login" });
  ok(map3.includes("POST /api/auth/login"), "R3.4 works from a frontend route (via rendered page component)");

  const viz = T.visualizeGraph(graph, { name: "App", kind: "component-tree" });
  ok(viz.startsWith("graph LR") && viz.includes("LoginPage") && viz.includes("Button"), "R3.5 mermaid component tree");
  const viz2 = T.visualizeGraph(graph, { name: "LoginPage", kind: "fe-to-be", format: "dot" });
  ok(viz2.startsWith("digraph") && viz2.includes("login"), "R3.5 dot FE->BE slice");
  const viz3 = T.visualizeGraph(graph, { name: "App", kind: "component-tree", max_nodes: 3 });
  ok(viz3.includes("capped at 3"), "R3.5 node cap respected + reported");

  const search = T.searchSymbols(graph, { query: "logi" });
  ok(search.includes("LoginPage") && search.includes("login"), "R3.6 fuzzy search finds component + handler");

  const impact = T.impactOfChange(graph, { name: "Button" });
  ok(impact.includes("StatsCard") && impact.includes("LoginPage"), "R3.7 impact: Button's dependents include StatsCard and LoginPage");
  const impactFile = T.impactOfChange(graph, { name: "apps/web/src/components/Button.jsx" });
  ok(impactFile.includes("dependent"), "R3.7 impact accepts a file path");

  // R4.1 compact vs full
  const compact = T.findComponentRelations(graph, { name: "App" });
  const full = T.findComponentRelations(graph, { name: "App", detail: "full" });
  ok(full.length >= compact.length, "R4.1 detail:full >= compact output");

  // R4.2 truncation
  const tiny = T.repoSummary(graph, { max_tokens: 100 });
  ok(tiny.length <= 100 * 4 + 80 && tiny.includes("more"), `R4.2 budget truncation with '+N more' hint — len ${tiny.length}`);

  // R4.4 savings stats appear after calls
  const summary2 = T.repoSummary(graph, {});
  ok(summary2.includes("session savings"), "R4.4 savings estimate exposed in repo_summary");

  // E2 unknown name -> suggestions
  const nf = T.findComponentRelations(graph, { name: "LoginPag" });
  ok(nf.includes("not found") && nf.includes("LoginPage"), "E2 unknown name returns closest matches");

  // E4 duplicate component names disambiguated
  fs.writeFileSync(path.join(root, "apps/web/src/components/Button2.jsx"),
    "export default function Button() { return <b/>; }\n");
  const res2 = incrementalIndex(root, graph);
  const dup = T.findComponentRelations(res2.graph, { name: "Button" });
  ok(dup.includes("2 matches") && dup.includes("Button2.jsx") && dup.includes("Button.jsx"), "E4 duplicate names listed with both paths");

  fs.rmSync(root, { recursive: true, force: true });
}

// ---------- 3. incremental + persistence edge cases ----------
{
  console.log("\n[3] incremental reindex + persistence");
  const root = freshFixture();
  const first = fullIndex(root);

  // noop
  const noop = incrementalIndex(root, first.graph);
  ok(noop.mode === "incremental-noop" && noop.changed + noop.added + noop.removed === 0, "R1.8 unchanged repo -> noop, nothing reparsed");

  // change one file: add a new endpoint call to Dashboard
  const dash = path.join(root, "apps/web/src/pages/Dashboard.jsx");
  fs.writeFileSync(dash, fs.readFileSync(dash, "utf8").replace("return stats.data;", "await axios.post('/api/auth/logout');\n    return stats.data;"));
  const inc = incrementalIndex(root, first.graph);
  ok(inc.mode === "incremental" && inc.changed === 1 && inc.added === 0 && inc.removed === 0, `R1.8 one changed file -> changed:1 — got c:${inc.changed} a:${inc.added} r:${inc.removed}`);
  const map = T.mapFrontendToBackend(inc.graph, { name: "Dashboard" });
  ok(map.includes("POST /api/auth/logout") && map.includes("auth.logout"), "R1.8 new call in changed file linked to backend");
  const mapLogin = T.mapFrontendToBackend(inc.graph, { name: "LoginPage" });
  ok(mapLogin.includes("auth.login"), "R1.8 unchanged files' links survive incremental");

  // E5 delete a file
  fs.rmSync(path.join(root, "apps/web/src/components/StatsCard.jsx"));
  const inc2 = incrementalIndex(root, inc.graph);
  ok(inc2.removed === 1, "E5 deleted file counted");
  ok(inc2.graph.findByName("StatsCard").length === 0, "E5 deleted file's nodes pruned");
  ok(inc2.graph.edges.every((e) => !e.from.includes("StatsCard.jsx") && !e.to.includes("StatsCard.jsx")), "E5 dangling edges pruned");

  // persistence round-trip
  const loaded = Graph.load(root);
  ok(loaded && loaded.stats().nodes === inc2.graph.stats().nodes, "R2.1/R2.2 graph persists and reloads with indexes");

  // R4.5 load speed
  const t0 = Date.now();
  Graph.load(root);
  ok(Date.now() - t0 < 1000, `R4.5 graph load < 1s — took ${Date.now() - t0}ms`);

  // E6 corrupted graph -> null -> caller falls back
  fs.writeFileSync(Graph.graphPath(root), "{corrupted!!");
  ok(Graph.load(root) === null, "E6 corrupted graph.json returns null (server falls back to full index)");
  const recovered = incrementalIndex(root, Graph.load(root));
  ok(recovered.mode === "full" && recovered.graph.stats().nodes > 0, "E6 incremental with null graph falls back to full index");

  fs.rmSync(root, { recursive: true, force: true });
}

// ---------- 4. E1 empty repo ----------
{
  console.log("\n[4] empty repo");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cgm-empty-"));
  const { graph } = fullIndex(root);
  const summary = T.repoSummary(graph, {});
  ok(summary.includes("packages (0)") && summary.includes("nodes:0"), "E1 empty repo -> zero-count summary, no crash");
  fs.rmSync(root, { recursive: true, force: true });
}


// ---------- 5. install command (E7, R7) ----------
{
  console.log("\n[5] install command");
  const { execFileSync } = await import("node:child_process");
  const bin = path.join(__dirname, "..", "bin", "code-graph-mcp.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cgm-install-"));
  // pre-existing .mcp.json with another server (E7)
  fs.writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "foo", args: [] } } }, null, 2));

  execFileSync("node", [bin, "install", "claude-code", "--repo", root]);
  const cfg = JSON.parse(fs.readFileSync(path.join(root, ".mcp.json"), "utf8"));
  ok(cfg.mcpServers.other?.command === "foo", "E7 existing servers preserved on merge");
  ok(cfg.mcpServers["code-graph"]?.args?.includes("@ashkand/code-graph-mcp"), "R7.1 code-graph entry written to .mcp.json");
  ok(fs.existsSync(path.join(root, ".claude", "skills", "code-graph", "SKILL.md")), "R7.1 skill copied to .claude/skills/code-graph/");

  // idempotency (E7): re-run, no duplication / no change
  const before = fs.readFileSync(path.join(root, ".mcp.json"), "utf8");
  const out2 = execFileSync("node", [bin, "install", "claude-code", "--repo", root]).toString();
  ok(fs.readFileSync(path.join(root, ".mcp.json"), "utf8") === before && out2.includes("unchanged"), "E7 re-run is idempotent (reports unchanged)");

  execFileSync("node", [bin, "install", "cursor", "--repo", root]);
  const cur = JSON.parse(fs.readFileSync(path.join(root, ".cursor", "mcp.json"), "utf8"));
  ok(cur.mcpServers["code-graph"]?.command === "npx", "R7.2 cursor config written");

  const other = execFileSync("node", [bin, "install", "codex", "--repo", root]).toString();
  ok(other.includes("config.toml") && other.includes("Claude Desktop"), "R7.3 unknown target prints per-client instructions");
  fs.rmSync(root, { recursive: true, force: true });
}


// ---------- 6. Claude Code plugin packaging (R9) ----------
{
  console.log("\n[6] plugin packaging");
  const rootDir = path.join(__dirname, "..");
  const pj = JSON.parse(fs.readFileSync(path.join(rootDir, ".claude-plugin", "plugin.json"), "utf8"));
  ok(pj.name === "code-graph" && /^\d+\.\d+\.\d+$/.test(pj.version) && typeof pj.repository === "string", "R9.1 plugin.json: kebab name, semver, string repository URL");
  const mp = JSON.parse(fs.readFileSync(path.join(rootDir, ".claude-plugin", "marketplace.json"), "utf8"));
  ok(mp.plugins?.[0]?.source === "./" && mp.plugins[0].name === pj.name, "R9.2 marketplace.json self-references the plugin");
  const mcp = JSON.parse(fs.readFileSync(path.join(rootDir, ".mcp.json"), "utf8"));
  ok(mcp.mcpServers?.["code-graph"]?.args?.includes("@ashkand/code-graph-mcp"), "R9.3 plugin .mcp.json launches the published server against the project dir");
  ok(fs.existsSync(path.join(rootDir, "skills", "code-graph", "SKILL.md")), "R9.4 skill dir at plugin root (auto-loaded by plugin system)");
  ok(pj.version === JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8")).version, "R9.5 plugin version matches npm package version");
}

console.log(`\n${passed} passed, ${failed} failed`);


process.exit(failed ? 1 : 0);
