// `code-graph-mcp install <target>` — one-command client setup (spec R7).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_SRC = path.join(__dirname, "..", "skills", "code-graph");

const SERVER_ENTRY = {
  command: "npx",
  args: ["-y", "github:dorkian/code-graph-mcp", "--repo", "."],
};

function mergeMcpJson(file, entryArgs) {
  let config = { mcpServers: {} };
  if (fs.existsSync(file)) {
    try { config = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { throw new Error(`${file} exists but is not valid JSON — fix it or remove it, then re-run install`); }
  }
  config.mcpServers ??= {};
  const already = JSON.stringify(config.mcpServers["code-graph"]) === JSON.stringify(entryArgs);
  config.mcpServers["code-graph"] = entryArgs; // idempotent overwrite of our own entry only
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
  return already ? "unchanged" : "written";
}

function copySkill(destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  fs.cpSync(SKILL_SRC, destDir, { recursive: true });
}

export function install(target, repo) {
  const lines = [];
  switch (target) {
    case "claude-code": {
      const mcpFile = path.join(repo, ".mcp.json");
      const state = mergeMcpJson(mcpFile, SERVER_ENTRY);
      lines.push(`${state}: ${mcpFile} (mcpServers.code-graph)`);
      const skillDest = path.join(repo, ".claude", "skills", "code-graph");
      copySkill(skillDest);
      lines.push(`copied skill -> ${skillDest}`);
      lines.push(`done. Restart Claude Code in ${repo} and ask: "where does <SomePage> land in the backend?"`);
      break;
    }
    case "cursor": {
      const mcpFile = path.join(repo, ".cursor", "mcp.json");
      const state = mergeMcpJson(mcpFile, { ...SERVER_ENTRY, args: ["-y", "github:dorkian/code-graph-mcp", "--repo", "${workspaceFolder}"] });
      lines.push(`${state}: ${mcpFile} (mcpServers.code-graph)`);
      lines.push("done. Reload Cursor; the code-graph tools appear under MCP.");
      break;
    }
    default: {
      lines.push(target ? `unknown target "${target}" — manual setup:` : "manual setup per client:");
      lines.push("");
      lines.push("Claude Code:    code-graph-mcp install claude-code --repo <path>");
      lines.push("Cursor:         code-graph-mcp install cursor --repo <path>");
      lines.push("");
      lines.push("Claude Desktop (claude_desktop_config.json):");
      lines.push('  "code-graph": { "command": "npx", "args": ["-y", "github:dorkian/code-graph-mcp", "--repo", "/abs/path/to/repo"] }');
      lines.push("");
      lines.push("Codex CLI (~/.codex/config.toml):");
      lines.push("  [mcp_servers.code-graph]");
      lines.push('  command = "npx"');
      lines.push('  args = ["-y", "github:dorkian/code-graph-mcp", "--repo", "/abs/path/to/repo"]');
      lines.push("");
      lines.push("Claude.ai / Claude Desktop custom connector (remote):");
      lines.push("  host with: npx -y github:dorkian/code-graph-mcp --repo <path> --http --port 3333 --auth-token <secret>");
      lines.push("  then add https://your-domain/mcp/<secret> in Settings > Connectors (see README).");
    }
  }
  return lines.join("\n");
}
