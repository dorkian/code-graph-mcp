// Graph store for code-graph-mcp.
// Nodes: { id, type, name, file?, extra? }
// Edges: { from, to, type }
// Persisted as JSON (.codegraph/graph.json); indexed in memory for O(1) lookups.

import fs from "node:fs";
import path from "node:path";

export const NODE_TYPES = [
  "package", "file", "component", "route", "endpoint-call", "api-route", "handler",
];

export class Graph {
  constructor(repoRoot) {
    this.repoRoot = repoRoot;
    this.nodes = new Map();          // id -> node
    this.edges = [];                 // { from, to, type }
    this.byName = new Map();         // lowercased name -> Set<id>
    this.byFile = new Map();         // relPath -> Set<id> (nodes defined in file)
    this.out = new Map();            // id -> [{to,type}]
    this.in = new Map();             // id -> [{from,type}]
    this.byEndpointPath = new Map(); // normalized path -> Set<id> (api-route + endpoint-call)
  }

  // ---------- mutation ----------
  addNode(node) {
    this.nodes.set(node.id, node);
    if (node.name) {
      const key = node.name.toLowerCase();
      if (!this.byName.has(key)) this.byName.set(key, new Set());
      this.byName.get(key).add(node.id);
    }
    if (node.file) {
      if (!this.byFile.has(node.file)) this.byFile.set(node.file, new Set());
      this.byFile.get(node.file).add(node.id);
    }
    if ((node.type === "api-route" || node.type === "endpoint-call") && node.extra?.normPath) {
      const k = node.extra.normPath;
      if (!this.byEndpointPath.has(k)) this.byEndpointPath.set(k, new Set());
      this.byEndpointPath.get(k).add(node.id);
    }
    return node;
  }

  addEdge(from, to, type) {
    if (!this.nodes.has(from) || !this.nodes.has(to)) return;
    this.edges.push({ from, to, type });
    if (!this.out.has(from)) this.out.set(from, []);
    this.out.get(from).push({ to, type });
    if (!this.in.has(to)) this.in.set(to, []);
    this.in.get(to).push({ from, type });
  }

  // Remove every node defined in `relPath` (and its edges). Used by incremental reindex.
  removeFile(relPath) {
    const ids = this.byFile.get(relPath);
    if (!ids) return 0;
    const dead = new Set(ids);
    // file node itself uses id `file:<rel>`
    dead.add(`file:${relPath}`);
    for (const id of dead) {
      const n = this.nodes.get(id);
      if (!n) continue;
      this.nodes.delete(id);
      if (n.name) this.byName.get(n.name.toLowerCase())?.delete(id);
      if (n.extra?.normPath) this.byEndpointPath.get(n.extra.normPath)?.delete(id);
    }
    this.byFile.delete(relPath);
    const before = this.edges.length;
    this.edges = this.edges.filter((e) => !dead.has(e.from) && !dead.has(e.to));
    this.rebuildAdjacency();
    return before - this.edges.length;
  }

  rebuildAdjacency() {
    this.out = new Map();
    this.in = new Map();
    for (const e of this.edges) {
      if (!this.out.has(e.from)) this.out.set(e.from, []);
      this.out.get(e.from).push({ to: e.to, type: e.type });
      if (!this.in.has(e.to)) this.in.set(e.to, []);
      this.in.get(e.to).push({ from: e.from, type: e.type });
    }
  }

  // ---------- queries ----------
  findByName(name) {
    return [...(this.byName.get(name.toLowerCase()) ?? [])].map((id) => this.nodes.get(id));
  }

  // Fuzzy: substring + subsequence scoring across node names and file paths.
  fuzzy(query, limit = 8, types = null) {
    const q = query.toLowerCase();
    const scored = [];
    for (const n of this.nodes.values()) {
      if (types && !types.includes(n.type)) continue;
      const hay = `${n.name ?? ""} ${n.file ?? ""}`.toLowerCase();
      let score = 0;
      const nameLc = (n.name ?? "").toLowerCase();
      if (nameLc === q) score = 100;
      else if (nameLc.startsWith(q)) score = 80;
      else if (nameLc.includes(q)) score = 60;
      else if (hay.includes(q)) score = 40;
      else if (isSubsequence(q, nameLc)) score = 20;
      if (score > 0) scored.push([score, n]);
    }
    scored.sort((a, b) => b[0] - a[0] || (a[1].name ?? "").length - (b[1].name ?? "").length);
    return scored.slice(0, limit).map(([, n]) => n);
  }

  neighbors(id, dir = "out", edgeTypes = null) {
    const list = (dir === "out" ? this.out : this.in).get(id) ?? [];
    return list
      .filter((e) => !edgeTypes || edgeTypes.includes(e.type))
      .map((e) => ({ node: this.nodes.get(dir === "out" ? e.to : e.from), type: e.type }))
      .filter((e) => e.node);
  }

  // BFS over reverse edges: who depends (directly or transitively) on `id`.
  dependents(id, maxDepth = 3, edgeTypes = ["imports", "renders", "calls", "hits-endpoint", "handled-by"]) {
    const seen = new Map(); // id -> depth
    let frontier = [id];
    for (let d = 1; d <= maxDepth && frontier.length; d++) {
      const next = [];
      for (const cur of frontier) {
        for (const { node } of this.neighbors(cur, "in", edgeTypes)) {
          if (node.id === id || seen.has(node.id)) continue;
          seen.set(node.id, d);
          next.push(node.id);
        }
      }
      frontier = next;
    }
    return [...seen.entries()].map(([nid, depth]) => ({ node: this.nodes.get(nid), depth }));
  }

  stats() {
    const byType = {};
    for (const n of this.nodes.values()) byType[n.type] = (byType[n.type] ?? 0) + 1;
    return { nodes: this.nodes.size, edges: this.edges.length, byType };
  }

  // ---------- persistence ----------
  static storageDir(repoRoot) { return path.join(repoRoot, ".codegraph"); }
  static graphPath(repoRoot) { return path.join(Graph.storageDir(repoRoot), "graph.json"); }
  static manifestPath(repoRoot) { return path.join(Graph.storageDir(repoRoot), "manifest.json"); }

  save() {
    const dir = Graph.storageDir(this.repoRoot);
    fs.mkdirSync(dir, { recursive: true });
    const payload = { version: 1, nodes: [...this.nodes.values()], edges: this.edges };
    fs.writeFileSync(Graph.graphPath(this.repoRoot), JSON.stringify(payload));
  }

  /** @returns {Graph|null} null when missing or corrupted (caller falls back to full index — spec E6) */
  static load(repoRoot) {
    try {
      const raw = fs.readFileSync(Graph.graphPath(repoRoot), "utf8");
      const data = JSON.parse(raw);
      if (data.version !== 1 || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) return null;
      const g = new Graph(repoRoot);
      for (const n of data.nodes) g.addNode(n);
      for (const e of data.edges) g.addEdge(e.from, e.to, e.type);
      return g;
    } catch {
      return null;
    }
  }
}

function isSubsequence(needle, hay) {
  let i = 0;
  for (const c of hay) if (c === needle[i]) i++;
  return i === needle.length;
}

// Shorten a list of repo-relative paths by stripping their longest common dir prefix.
export function shortenPaths(paths) {
  if (paths.length < 2) return { prefix: "", paths };
  const split = paths.map((p) => p.split("/"));
  let common = 0;
  outer: while (true) {
    const seg = split[0][common];
    if (seg === undefined) break;
    for (const s of split) {
      if (s.length - 1 <= common || s[common] !== seg) break outer;
    }
    common++;
  }
  if (common === 0) return { prefix: "", paths };
  const prefix = split[0].slice(0, common).join("/") + "/";
  return { prefix, paths: paths.map((p) => p.slice(prefix.length)) };
}
