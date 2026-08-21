// MCP server exposing the code graph tools (spec R3), over stdio or
// Streamable HTTP (spec R8, for Claude custom connectors).
import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { Graph } from "./graph.js";
import { fullIndex } from "./indexer.js";
import * as T from "./tools.js";

const detailParam = z.enum(["compact", "full"]).optional().describe("compact (default) = terse line output; full = expanded lists");
const maxTokensParam = z.number().int().min(100).max(20000).optional().describe("response token budget (default 2000)");

function loadOrIndex(repoRoot) {
  let graph = Graph.load(repoRoot);
  if (!graph) {
    const res = fullIndex(repoRoot);
    graph = res.graph;
    console.error(`[code-graph-mcp] full index: ${graph.stats().nodes} nodes in ${res.ms}ms (${res.warnings.length} warnings)`);
  } else {
    console.error(`[code-graph-mcp] loaded graph: ${graph.stats().nodes} nodes / ${graph.stats().edges} edges`);
  }
  return { graph };
}

export function buildServer(ref) {
  const server = new McpServer({ name: "code-graph-mcp", version: "0.2.0" });
  const text = (s) => ({ content: [{ type: "text", text: s }] });

  server.registerTool("repo_summary", {
    title: "Repo summary",
    description: "High-level overview of the indexed repo: packages, dependency highlights, frontend routes, backend routes, node/edge counts, and session token-savings stats. Call this FIRST for any structural question instead of listing directories.",
    inputSchema: { detail: detailParam, max_tokens: maxTokensParam },
  }, async (a) => text(T.repoSummary(ref.graph, a)));

  server.registerTool("find_component_relations", {
    title: "Find component relations",
    description: "Given a component or route name, return everything related: child components it renders, parents that render it, hooks/stores used, endpoints it calls, and file import relationships. Use instead of grepping for usages.",
    inputSchema: { name: z.string().describe("component or route name, e.g. LoginPage or /login"), detail: detailParam, max_tokens: maxTokensParam },
  }, async (a) => text(T.findComponentRelations(ref.graph, a)));

  server.registerTool("map_frontend_to_backend", {
    title: "Map frontend to backend",
    description: "Trace the full chain Component/Route -> HTTP call -> backend route -> handler function. Accepts a frontend name (LoginPage), a route (/login), or an endpoint path (/api/login) and works from either end. Use for 'where does X land in the backend?' questions.",
    inputSchema: { name: z.string().describe("component name, frontend route, or endpoint path"), max_tokens: maxTokensParam },
  }, async (a) => text(T.mapFrontendToBackend(ref.graph, a)));

  server.registerTool("visualize_graph", {
    title: "Visualize graph slice",
    description: "Return a Mermaid (default) or Graphviz DOT diagram for a slice of the graph: kind 'component-tree' (render hierarchy under a component) or 'fe-to-be' (frontend-to-backend flow). Paste the Mermaid block directly into chat to render it.",
    inputSchema: {
      name: z.string().describe("root component/route/endpoint for the slice"),
      kind: z.enum(["component-tree", "fe-to-be"]).optional(),
      format: z.enum(["mermaid", "dot"]).optional(),
      max_nodes: z.number().int().min(3).max(200).optional(),
      max_tokens: maxTokensParam,
    },
  }, async (a) => text(T.visualizeGraph(ref.graph, a)));

  server.registerTool("search_symbols", {
    title: "Search symbols",
    description: "Fuzzy search any indexed node (components, routes, endpoints, handlers, files, packages) by name or path. Use instead of grep/find for 'where is X defined?'.",
    inputSchema: {
      query: z.string(),
      types: z.array(z.enum(["package", "file", "component", "route", "endpoint-call", "api-route", "handler"])).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      max_tokens: maxTokensParam,
    },
  }, async (a) => text(T.searchSymbols(ref.graph, a)));

  server.registerTool("impact_of_change", {
    title: "Impact of change (blast radius)",
    description: "Given a component, handler, endpoint, or file path, list everything that depends on it (directly and transitively, up to depth N). Use before refactors and when debugging 'what breaks if I change this?'.",
    inputSchema: { name: z.string().describe("node name or repo-relative file path"), depth: z.number().int().min(1).max(6).optional(), max_tokens: maxTokensParam },
  }, async (a) => text(T.impactOfChange(ref.graph, a)));

  server.registerTool("reindex", {
    title: "Reindex repo",
    description: "Refresh the graph. Incremental by default (only changed files reparsed); pass full:true to rebuild from scratch. Call after significant code edits.",
    inputSchema: { full: z.boolean().optional() },
  }, async (a) => text(T.reindex(ref, a)));

  return server;
}

// ---------- stdio (Claude Code, Cursor, Codex CLI, local clients) ----------
export async function startServer(repoRoot) {
  const ref = loadOrIndex(repoRoot); // mutable ref so reindex can swap the instance
  const server = buildServer(ref);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[code-graph-mcp] ready (stdio)");
  return server;
}

// ---------- Streamable HTTP (Claude custom connectors, MCP connector API) ----------
// Stateless: a fresh McpServer+transport per request; the graph ref is shared
// so the index is loaded once and reused across requests (spec R8.2).
export async function startHttpServer(repoRoot, { port = 3333, host = "127.0.0.1", token = null } = {}) {
  const ref = loadOrIndex(repoRoot);

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    const segs = url.pathname.split("/").filter(Boolean);
    const isMcp = segs[0] === "mcp";
    if (!isMcp) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found; MCP endpoint is /mcp" }));
      return;
    }
    // auth (spec R8.3): Authorization: Bearer <token> OR /mcp/<token>
    if (token) {
      const header = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const pathToken = segs[1] ?? "";
      if (header !== token && pathToken !== token) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "unauthorized" }, id: null }));
        return;
      }
    }
    if (req.method === "GET" || req.method === "DELETE") {
      // stateless mode: no SSE stream / session teardown to serve
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "stateless server: POST only" }, id: null }));
      return;
    }
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
      const server = buildServer(ref);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: `internal error: ${e.message}` }, id: null }));
      }
    }
  });

  await new Promise((resolve) => httpServer.listen(port, host, resolve));
  const shownPath = token ? `/mcp/<token>` : "/mcp";
  console.error(`[code-graph-mcp] ready (streamable http) on http://${host}:${port}${shownPath}${token ? " (token required)" : " (no auth — keep this off the public internet)"}`);
  return httpServer;
}
