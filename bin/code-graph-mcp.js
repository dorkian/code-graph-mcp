#!/usr/bin/env node
// code-graph-mcp CLI
//   code-graph-mcp --repo <path>                          MCP server (stdio)
//   code-graph-mcp --repo <path> --http [--port N] [--auth-token T]
//                                                         MCP server (Streamable HTTP)
//   code-graph-mcp --repo <path> --index [--full]         index only and exit
//   code-graph-mcp install claude-code|cursor [--repo p]  configure a client
import path from "node:path";
import fs from "node:fs";
import { fullIndex, incrementalIndex } from "../src/indexer.js";
import { Graph } from "../src/graph.js";
import { startServer, startHttpServer } from "../src/server.js";
import { install } from "../src/install.js";

const args = process.argv.slice(2);
function flag(name) { return args.includes(name); }
function opt(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
}

if (flag("--help") || flag("-h")) {
  console.log(`code-graph-mcp — local code-intelligence MCP server

Usage:
  code-graph-mcp --repo <path>                       start MCP server (stdio)
  code-graph-mcp --repo <path> --http                start MCP server (Streamable HTTP)
      [--port 3333] [--host 127.0.0.1] [--auth-token <secret>]
  code-graph-mcp --repo <path> --index [--full]      build/refresh index and exit
  code-graph-mcp install claude-code [--repo <path>] write .mcp.json + copy skill
  code-graph-mcp install cursor      [--repo <path>] write .cursor/mcp.json
  code-graph-mcp install                             print setup for other clients

The graph is stored at <repo>/.codegraph/ (add it to .gitignore).`);
  process.exit(0);
}

const repo = path.resolve(opt("--repo", process.env.CODE_GRAPH_REPO ?? process.cwd()));

if (args[0] === "install") {
  try { console.log(install(args[1], repo)); process.exit(0); }
  catch (e) { console.error(`install failed: ${e.message}`); process.exit(1); }
}

if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) {
  console.error(`[code-graph-mcp] not a directory: ${repo}`);
  process.exit(1);
}

if (flag("--index")) {
  const existing = flag("--full") ? null : Graph.load(repo);
  const res = existing ? incrementalIndex(repo, existing) : fullIndex(repo);
  const s = res.graph.stats();
  console.log(`indexed (${res.mode}): ${s.nodes} nodes, ${s.edges} edges in ${res.ms}ms; warnings: ${res.warnings.length}`);
  for (const w of res.warnings.slice(0, 10)) console.log(`  warn: ${w}`);
  process.exit(0);
}

if (flag("--http")) {
  startHttpServer(repo, {
    port: Number(opt("--port", 3333)),
    host: opt("--host", "127.0.0.1"),
    token: opt("--auth-token", null),
  }).catch((e) => { console.error("[code-graph-mcp] fatal:", e); process.exit(1); });
} else {
  startServer(repo).catch((e) => { console.error("[code-graph-mcp] fatal:", e); process.exit(1); });
}
