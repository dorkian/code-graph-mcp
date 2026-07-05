---
name: code-graph
description: >-
  Answer questions about repo structure, architecture, and frontend-to-backend
  flows by querying the code-graph-mcp tools instead of grepping and reading
  files. Use this skill whenever the user asks where something is defined, what
  uses or depends on a component, which backend endpoint or handler a page/route
  hits, what a repo or package contains, what breaks if a file changes, or wants
  a diagram of a component tree or FE→BE flow. Also use it BEFORE editing code
  when adding a feature, to pick the right files with repo_summary and
  find_component_relations first. Do NOT fall back to read_file/grep for these
  structural questions while the code-graph MCP server is connected — read files
  only after the graph has named the exact files worth reading.
---

# Code Graph

The `code-graph-mcp` server holds a pre-built knowledge graph of this repo:
packages, files, components, frontend routes, HTTP calls, backend routes, and
handler functions, with the edges between them. One tool call against the graph
replaces a grep plus several file reads — use it first, read files second.

## Question → tool mapping

| The user asks… | Call |
|---|---|
| "Where does login land in the backend?" / "Which handler serves /users/:id?" | `map_frontend_to_backend` with the component, route, or path |
| "What uses `Button`?" / "What does `Dashboard` depend on?" | `find_component_relations` |
| "What's in this repo?" / "Which packages/services exist?" | `repo_summary` |
| "Where is X defined?" | `search_symbols` (never grep for this) |
| "What breaks if I change X?" / before a refactor | `impact_of_change` |
| "Show me the component tree / the flow" | `visualize_graph` |
| Results look stale after edits | `reindex` (incremental, cheap) |

## Workflow: answering a structural question

1. Call the single most specific tool from the table — not `repo_summary`
   first "for context" unless the question is actually repo-wide.
2. Answer from the tool output. Only `read_file` the specific files the graph
   named, and only if the user needs code-level detail beyond structure.
3. If a name isn't found, the tool returns closest matches — pick the right
   one and retry rather than switching to grep.

## Workflow: adding a feature or fixing a bug

1. `repo_summary` — identify the right package/service.
2. `find_component_relations` on the nearest existing component/route — see
   its hooks, children, and endpoints so the new code matches local patterns.
3. `map_frontend_to_backend` if the change crosses the FE/BE boundary — know
   the handler before touching the client call (and vice versa).
4. `impact_of_change` on anything you're about to modify — list the blast
   radius and check the dependents after editing.
5. Only now read/edit the specific files identified. After substantial edits,
   call `reindex` so later questions in the session stay accurate.

## Token discipline

- Default `detail: "compact"` is almost always enough; only pass
  `detail: "full"` when the compact output was truncated on the part you need.
- Outputs end with `…+N more (refine query…)` when capped — refine (add
  `types`, a more specific name) rather than immediately raising `max_tokens`.
- Don't re-call a tool you already called with the same arguments in this
  conversation; the graph doesn't change unless files change.

## Diagrams

`visualize_graph` returns a ready `graph LR` Mermaid block (or DOT with
`format: "dot"`). Paste the Mermaid block into the reply inside a
```mermaid fenced code block so UIs that support it render the diagram; when
the interface can't render Mermaid, summarize the same slice as an indented
ASCII tree instead. Use `kind: "fe-to-be"` for request-flow questions and
`kind: "component-tree"` for UI hierarchy questions.
