# Spec: code-graph-mcp — local code-intelligence MCP server + Claude skill

## Objective

Build a local, zero-config code-intelligence MCP server ("code-graph-mcp") plus a
Claude Code skill, publishable to github.com/dorkian. It scans a mono-repo
(frontend + backend + automation), builds a knowledge graph of packages, routes,
components, API client calls, endpoints and handlers, and exposes MCP tools that
any MCP client (Claude Code, Cursor, Codex CLI, OpenCode) can query instead of
repeatedly grepping/reading files. Goal: fewer tool calls, fewer tokens, better
structural answers — especially frontend→backend flows.

## Requirements

### R1 — Indexer
- R1.1 Walks a target repo, skipping `node_modules`, `.git`, `dist`, `build`,
  `.venv`, `__pycache__`, and binary files.
- R1.2 Detects packages/projects: npm workspaces + any directory containing
  `package.json`, `pyproject.toml`, or `requirements.txt`.
- R1.3 Detects frontend routes: React Router (`<Route path=...>`,
  `createBrowserRouter` route objects) and file-based routes (`pages/` or
  `app/` directory conventions).
- R1.4 Detects components: exported function/arrow/class components in
  `.jsx/.tsx/.js/.ts` files (PascalCase heuristic) and their import
  relationships (relative imports resolved to files).
- R1.5 Detects HTTP client calls: `fetch(...)`, `axios.<method>(...)`,
  `axios(...)`, and `<client>.get/post/put/patch/delete(...)` where the URL is
  a string or template literal; template placeholders normalized to `:param`.
- R1.6 Detects backend routes/handlers: FastAPI (`@app.get`, `@router.post`,
  `APIRouter(prefix=...)` incl. `include_router(..., prefix=...)`), Flask
  (`@app.route`), and Express (`app.get('/x', fn)`, `router.post`, incl.
  `app.use('/prefix', router)` prefix resolution).
- R1.7 Builds a graph: nodes (package, file, component, route, endpoint-call,
  api-route, handler) and edges (contains, imports, renders/uses, calls,
  hits-endpoint, handled-by).
- R1.8 Incremental re-index: a per-file content-hash manifest; unchanged files
  are not re-parsed on subsequent runs; deleted files are pruned from the graph.

### R2 — Storage
- R2.1 Graph persisted locally as JSON at `<repo>/.codegraph/graph.json`
  (chosen over SQLite: zero native deps, trivially inspectable/diffable).
- R2.2 In-memory indexes (Maps by id, name, file, endpoint path) built on load
  so every tool lookup is O(1)/O(log n), never a filesystem scan.
- R2.3 Manifest with file hashes stored at `<repo>/.codegraph/manifest.json`.

### R3 — MCP server and tools
- R3.1 Stdio MCP server built on `@modelcontextprotocol/sdk`, runnable via
  `npx`/`node bin/code-graph-mcp.js --repo <path>`; auto-indexes on start if no
  graph exists, otherwise loads the stored graph. The CLI also supports
  `--index` (and `--index --full`) to build/refresh the cache and exit, for CI
  or git-hook pre-warming.
- R3.2 `repo_summary` — packages, file/component/route/endpoint counts, major
  dependencies per package, top-level structure.
- R3.3 `find_component_relations` — given a component or route name: imports,
  importers, hooks/stores used, child components rendered, endpoints called.
- R3.4 `map_frontend_to_backend` — given a route/component/endpoint: the chain
  `Component → HTTP call → backend route → handler function` (e.g. `LoginPage →
  POST /api/login → auth.login`). Works from either end (FE name or endpoint
  path).
- R3.5 `visualize_graph` — Mermaid (default) or Graphviz DOT for a slice:
  component tree of X, or FE→BE flow of X, with a node cap.
- R3.6 `search_symbols` — fuzzy lookup of any node by name/path so agents
  never need to grep for "where is X defined".
- R3.7 `impact_of_change` — given a file or component, the downstream
  dependents (blast radius) up to depth N — for refactors and debugging.
- R3.8 `reindex` — incremental by default, `full: true` to force; returns
  counts of changed/added/removed files and time taken.

### R4 — Token/performance optimizations (differentiators)
- R4.1 Every tool accepts `detail: "compact" | "full"` (default compact).
  Compact output is line-oriented structured text, not pretty-printed JSON.
- R4.2 Every tool output is token-budgeted: hard cap per response (default
  ~2000 tokens ≈ 8000 chars, override via `max_tokens` param); truncation
  appends `…+N more (refine query)` instead of overflowing.
- R4.3 Paths are shortened by stripping the repo root and, in lists, the
  longest common prefix.
- R4.4 The server tracks per-session stats (tool calls served, chars returned,
  estimated chars an agent would have spent reading the raw files instead) and
  exposes them in `repo_summary` as a savings estimate.
- R4.5 Startup loads graph from disk in <1s for a ~1k-file repo (no re-parse).

### R5 — Claude skill
- R5.1 A `skills/code-graph/SKILL.md` teaching Claude Code to prefer the MCP
  tools over `read_file`/grep for structural questions, with concrete
  trigger→tool patterns ("where does login land in the backend?" →
  `map_frontend_to_backend`), a workflow for adding features
  (`repo_summary` → `find_component_relations` → then read only the files
  named), and guidance to render Mermaid slices inline.

### R6 — Publishable repo package
- R6.1 Repo layout: `bin/`, `src/`, `skills/`, `test/` (with fixture
  mono-repo), `README.md`, `LICENSE` (MIT, © dorkian), `package.json` (name
  `@ashkand/code-graph-mcp`, bin entry, repository field pointing at
  github.com/dorkian/code-graph-mcp), `.gitignore`, example `.mcp.json`
  snippet for Claude Code and Cursor config in README.
- R6.2 README covers: what it is, install (npx + clone), client setup (Claude
  Code, Cursor, generic), tool reference, the token-savings design, and how to
  publish/push (git remote add … since credentials aren't available here).
- R6.3 Delivered as a browsable folder plus a `.tar.gz` archive ready to push.

## Constraints
- Node.js ≥ 18, dependencies limited to `@modelcontextprotocol/sdk` and `zod`
  (its peer). No native modules, no tree-sitter, no SQLite driver — parsing is
  regex/heuristic based and documented as such.
- Indexer must handle files it can't parse by skipping them with a warning
  count, never crashing the run.
- All tools must respond from the in-memory graph only (no file reads at query
  time), except `reindex`.

## Edge Cases
- E1 Empty repo / repo with no recognizable packages → `repo_summary` still
  answers with zero counts, not an error.
- E2 Unknown component/route name in any lookup tool → helpful "not found,
  closest matches: …" using the fuzzy index, not an empty reply.
- E3 Template-literal endpoints (`` `${API}/users/${id}` ``) → normalized so
  `/users/:id` still matches backend `/users/{user_id}` and `/users/:id`.
- E4 Two files exporting a component with the same name → tools disambiguate
  by listing both with paths.
- E5 Deleted file between indexes → incremental reindex removes its nodes and
  dangling edges.
- E6 Graph file corrupted/missing at startup → server falls back to a fresh
  full index instead of crashing.

## Definition of Done
- D1 `npm test` runs an automated suite against a bundled fixture mono-repo
  (React frontend + FastAPI + Express service) and passes, covering: package
  detection, route detection (FE and BE), component graph edges, FE→BE
  endpoint matching incl. E3, incremental reindex incl. E5, corrupted-graph
  recovery E6, unknown-name suggestions E2, and truncation R4.2.
- D2 An MCP smoke test speaks JSON-RPC over stdio to the real server binary:
  `initialize`, `tools/list` shows all 7 tools, and a `tools/call` of
  `map_frontend_to_backend` on the fixture returns the login FE→BE chain.
- D3 README, LICENSE, skill file, and archive exist as specified in R6.

## Amendment v0.2 (user-requested)

### R7 — one-command install + agent-install prompt
- R7.1 `code-graph-mcp install claude-code [--repo <path>]` writes/merges
  `.mcp.json` (adds a `code-graph` server entry) and copies the skill into
  `.claude/skills/code-graph/` in the target repo.
- R7.2 `code-graph-mcp install cursor [--repo <path>]` writes/merges
  `.cursor/mcp.json`.
- R7.3 Merging preserves any existing `mcpServers` entries and is idempotent;
  `install` with an unknown/omitted target prints per-client instructions
  (Claude Desktop, Codex CLI, generic) instead of failing.
- R7.4 README gains a copy-paste "Install with your AI" prompt block that any
  agent (Claude Code, Cursor, Codex) can execute to set the project up.

### R8 — HTTP mode (Claude custom connector support)
- R8.1 `--http [--port N] [--host H] [--auth-token T]` serves MCP over
  Streamable HTTP at `/mcp` (and `/mcp/<token>` when a token is set).
- R8.2 Stateless per-request MCP handling; the code graph stays shared
  in-memory across requests (indexed/loaded once at startup).
- R8.3 When `--auth-token` is set, requests must carry it as
  `Authorization: Bearer <T>` or as the `/mcp/<T>` path segment; otherwise 401.
  When no token is set, `/mcp` is open (documented as LAN/tunnel-only usage).
- R8.4 README documents: Claude.ai/Desktop custom connectors require a public
  Streamable-HTTP URL (stdio can't be added as a connector), a VPS + Caddy
  reverse-proxy example, and the security caveat that the graph exposes repo
  structure.

### Additional edge cases
- E7 `install claude-code` into a repo with an existing `.mcp.json` containing
  other servers preserves them and doesn't duplicate `code-graph` on re-run.
- E8 HTTP mode with a configured token: wrong/missing token → 401; correct
  token via either header or path → normal MCP response.

### Additional definition of done
- D4 Automated tests cover: install merge/idempotency (E7), and an HTTP smoke
  test (initialize + tools/list + tools/call over real HTTP, plus the 401 case).

### R9 — Claude Code plugin packaging (Amendment v0.3)
- R9.1 `.claude-plugin/plugin.json` manifest: name `code-graph` (skill
  namespace), semver, author, string repository URL.
- R9.2 `.claude-plugin/marketplace.json` making the repo its own marketplace
  with a `source: "./"` self-reference, so install is
  `/plugin marketplace add dorkian/code-graph-mcp` +
  `/plugin install code-graph@code-graph-mcp`.
- R9.3 Plugin-level `.mcp.json` launching `npx -y @ashkand/code-graph-mcp
  --repo .` automatically when the plugin is enabled.
- R9.4 Existing `skills/code-graph/` is auto-loaded by the plugin system
  (namespaced as code-graph:code-graph).
- R9.5 Plugin version kept in lockstep with the npm package version; README
  documents plugin install as the recommended Claude Code path.
