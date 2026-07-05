// Lightweight regex/heuristic parsers. Deliberately not a full AST:
// fast, zero native deps, and "good enough" for structural graphs.
// Every parser returns { components, routes, calls, imports, apiRoutes } fragments.

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "options", "head"];

// ---------- shared: endpoint path normalization (spec E3) ----------
// `${API}/users/${id}` -> /users/:param ; /users/{user_id} -> /users/:param ; /users/:id -> /users/:param
export function normalizeEndpoint(raw) {
  let p = raw.trim();
  p = p.replace(/\$\{[^}]*\}/g, ":param");     // template literals
  p = p.replace(/\{[^}]*\}/g, ":param");       // FastAPI-style {id}
  p = p.replace(/:[A-Za-z_][\w]*/g, ":param"); // express-style :id
  // strip scheme+host and leading base-var placeholders
  p = p.replace(/^https?:\/\/[^/]+/i, "");
  p = p.replace(/^:param(?=\/)/, "");          // `${API_BASE}/users` -> /users
  if (!p.startsWith("/")) p = "/" + p;
  p = p.replace(/\/{2,}/g, "/");
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  p = p.split("?")[0];
  return p.toLowerCase();
}

// ---------- JS/TS frontend ----------
export function parseJsTs(rel, src) {
  const out = { components: [], routes: [], calls: [], imports: [], apiRoutes: [] };

  // imports: import X from './y'; import { a, b } from "../z"; require('./w')
  const importRe = /import\s+(?:[\w${},*\s]+?\s+from\s+)?["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of src.matchAll(importRe)) {
    const spec = m[1] ?? m[2];
    if (spec) out.imports.push(spec);
  }

  // components: exported PascalCase function/arrow/class
  const compRes = [
    /export\s+default\s+function\s+([A-Z]\w*)/g,
    /export\s+(?:default\s+)?class\s+([A-Z]\w*)/g,
    /export\s+function\s+([A-Z]\w*)/g,
    /export\s+(?:default\s+)?const\s+([A-Z]\w*)\s*(?::[^=]+)?=\s*(?:React\.)?(?:memo\(|forwardRef\()?\s*(?:async\s*)?(?:function|\()/g,
    /(?:^|\n)\s*(?:const|function)\s+([A-Z]\w*)\s*(?:=\s*)?\((?:[^)]*)\)\s*(?:=>)?\s*\{[\s\S]{0,400}?return\s*\(?\s*</g,
  ];
  const seen = new Set();
  for (const re of compRes) {
    for (const m of src.matchAll(re)) {
      if (!seen.has(m[1])) { seen.add(m[1]); out.components.push(m[1]); }
    }
  }

  // hooks used (custom useXxx) — recorded as "uses" targets
  out.hooks = [...new Set([...src.matchAll(/\buse[A-Z]\w*/g)].map((m) => m[0]))]
    .filter((h) => !["useState", "useEffect", "useMemo", "useCallback", "useRef", "useContext", "useReducer", "useLayoutEffect", "useId", "useTransition"].includes(h));

  // JSX children rendered: <PascalCase
  out.rendered = [...new Set([...src.matchAll(/<([A-Z]\w*)[\s/>]/g)].map((m) => m[1]))]
    .filter((c) => !["Fragment", "React", "Suspense", "StrictMode"].includes(c));

  // React Router: <Route path="/x" element={<Comp/>}> (attrs in either order)
  const routeTagRe = /<Route\b[^>]*>/g;
  for (const m of src.matchAll(routeTagRe)) {
    const tag = m[0];
    const p = tag.match(/path\s*=\s*["']([^"']+)["']/);
    const el = tag.match(/element\s*=\s*\{\s*<([A-Z]\w*)/) ?? tag.match(/component\s*=\s*\{\s*([A-Z]\w*)/);
    if (p) out.routes.push({ path: p[1], component: el?.[1] ?? null });
  }
  // createBrowserRouter([{ path: '/x', element: <Comp/> }, ...])
  const objRouteRe = /path\s*:\s*["']([^"']+)["'][\s\S]{0,200}?(?:element\s*:\s*<([A-Z]\w*)|Component\s*:\s*([A-Z]\w*))/g;
  for (const m of src.matchAll(objRouteRe)) {
    out.routes.push({ path: m[1], component: m[2] ?? m[3] ?? null });
  }

  // HTTP calls
  // fetch('...', { method: 'POST' })  /  fetch(`...`)
  const fetchRe = /fetch\s*\(\s*(["'`])([\s\S]*?)\1\s*(?:,\s*\{([\s\S]{0,300}?)\})?/g;
  for (const m of src.matchAll(fetchRe)) {
    const url = m[2];
    if (!looksLikeUrlPath(url)) continue;
    const method = m[3]?.match(/method\s*:\s*["'`](\w+)["'`]/i)?.[1]?.toUpperCase() ?? "GET";
    out.calls.push({ method, raw: url, normPath: normalizeEndpoint(url) });
  }
  // axios.get('...') / api.post(`...`) / client.delete('...')
  const clientRe = new RegExp(String.raw`\b(\w+)\.(${HTTP_METHODS.join("|")})\s*\(\s*(["'\`])([\s\S]*?)\3`, "g");
  for (const m of src.matchAll(clientRe)) {
    const [, obj, method, , url] = m;
    if (obj === "router" || obj === "app" || obj === "server") continue; // express server-side, handled below
    if (!looksLikeUrlPath(url)) continue;
    out.calls.push({ method: method.toUpperCase(), raw: url, normPath: normalizeEndpoint(url), client: obj });
  }
  // axios({ url: '...', method: 'post' })
  const axiosCfgRe = /axios\s*\(\s*\{([\s\S]{0,400}?)\}\s*\)/g;
  for (const m of src.matchAll(axiosCfgRe)) {
    const url = m[1].match(/url\s*:\s*["'`]([^"'`]+)["'`]/)?.[1];
    if (!url || !looksLikeUrlPath(url)) continue;
    const method = m[1].match(/method\s*:\s*["'`](\w+)["'`]/)?.[1]?.toUpperCase() ?? "GET";
    out.calls.push({ method, raw: url, normPath: normalizeEndpoint(url) });
  }

  // Express backend routes in JS: app.get('/x', handler) / router.post('/y', fn)
  const expressRe = new RegExp(String.raw`\b(app|router|server)\.(${HTTP_METHODS.join("|")})\s*\(\s*(["'\`])([^"'\`]+)\3\s*,\s*([\w.]+|async|\()`, "g");
  for (const m of src.matchAll(expressRe)) {
    const [, , method, , p, handlerTok] = m;
    const handler = /^[\w.]+$/.test(handlerTok) && !["async"].includes(handlerTok) ? handlerTok : null;
    out.apiRoutes.push({ method: method.toUpperCase(), path: p, handler, framework: "express" });
  }
  // app.use('/prefix', someRouter)
  out.mounts = [];
  const useRe = /\b(?:app|server)\.use\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*(\w+)/g;
  for (const m of src.matchAll(useRe)) out.mounts.push({ prefix: m[1], router: m[2] });

  return out;
}

function looksLikeUrlPath(s) {
  return /^(https?:\/\/|\/|`?\$\{)/.test(s) || s.startsWith("${") || /^[\w-]+\/[\w-]/.test(s) === false && s.includes("/");
}

// ---------- Python backend (FastAPI / Flask) ----------
export function parsePython(rel, src) {
  const out = { apiRoutes: [], routerPrefixes: {}, includes: [], pyImports: [] };

  // from .auth import router as auth_router  /  from app.users import router
  const fromImportRe = /from\s+([\w.]+)\s+import\s+([\w,\s]+?)(?:\n|$)/g;
  for (const m of src.matchAll(fromImportRe)) {
    for (const part of m[2].split(",")) {
      const seg = part.trim().match(/^(\w+)(?:\s+as\s+(\w+))?$/);
      if (seg) out.pyImports.push({ module: m[1], name: seg[1], alias: seg[2] ?? seg[1] });
    }
  }

  // router = APIRouter(prefix="/auth")
  const apiRouterRe = /(\w+)\s*=\s*APIRouter\s*\(([^)]*)\)/g;
  for (const m of src.matchAll(apiRouterRe)) {
    const prefix = m[2].match(/prefix\s*=\s*["']([^"']+)["']/)?.[1] ?? "";
    out.routerPrefixes[m[1]] = prefix;
  }
  // app.include_router(auth_router, prefix="/api")
  const includeRe = /\.include_router\s*\(\s*([\w.]+)([^)]*)\)/g;
  for (const m of src.matchAll(includeRe)) {
    const prefix = m[2].match(/prefix\s*=\s*["']([^"']+)["']/)?.[1] ?? "";
    out.includes.push({ router: m[1].split(".").pop(), prefix });
  }
  // @app.get("/path") / @router.post("/path")  followed by def name(
  const decoRe = new RegExp(String.raw`@(\w+)\.(${HTTP_METHODS.join("|")})\s*\(\s*["']([^"']+)["'][^)]*\)\s*(?:@[\w.()\s"',=]+\s*)*(?:async\s+)?def\s+(\w+)`, "g");
  for (const m of src.matchAll(decoRe)) {
    const [, obj, method, p, fn] = m;
    out.apiRoutes.push({ method: method.toUpperCase(), path: p, handler: fn, routerVar: obj, framework: "fastapi" });
  }
  // Flask: @app.route("/path", methods=["POST"]) def fn
  const flaskRe = /@(\w+)\.route\s*\(\s*["']([^"']+)["']([^)]*)\)\s*(?:async\s+)?def\s+(\w+)/g;
  for (const m of src.matchAll(flaskRe)) {
    const methods = m[3].match(/methods\s*=\s*\[([^\]]+)\]/)?.[1]
      ?.split(",").map((s) => s.replace(/["'\s]/g, "").toUpperCase()) ?? ["GET"];
    for (const method of methods) {
      out.apiRoutes.push({ method, path: m[2], handler: m[4], routerVar: m[1], framework: "flask" });
    }
  }
  return out;
}
