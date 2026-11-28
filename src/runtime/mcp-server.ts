import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig } from "../core/config.js";
import { ContextIndexDb } from "../core/index-db.js";
import { runRepoChecks } from "../engine/check-runner.js";
import { assembleJitContext } from "./router.js";

export function createContextMcpServer(repoRoot: string): McpServer {
  const server = new McpServer({
    name: "agent-context-layer",
    version: "0.1.0",
  });

  server.tool(
    "context_pull",
    "Pull surgical, token-budgeted repo invariants, path-scoped lessons, and active swarm notes for specific files.",
    {
      paths: z.array(z.string()).min(1).describe("Relative or absolute file paths being inspected or edited."),
      include_always: z.boolean().optional().describe("Include always-on repo constitution (default false)."),
      token_budget: z.number().int().positive().optional().describe("Override max tokens for returned context."),
    },
    async ({ paths, include_always, token_budget }) => {
      const config = loadConfig(repoRoot);
      // lessons edited on disk since the last index are picked up here: no hook indexes them any more
      const db = new ContextIndexDb(repoRoot, config);
      try {
        await db.syncFromDisk(repoRoot, config);
      } finally {
        db.close();
      }
      const result = await assembleJitContext({
        repoRoot,
        config,
        paths,
        includeAlways: include_always ?? false,
        tokenBudget: token_budget,
      });
      return {
        content: [
          {
            type: "text",
            text: result.formattedText || "No scoped lessons matched the requested paths.",
          },
        ],
      };
    },
  );

  server.tool(
    "context_history",
    "Query Warm episodic session summaries with progressive disclosure (index -> timeline -> detail).",
    {
      query: z.string().describe("Search query (topic, file path, error, or empty for most recent)."),
      depth: z.enum(["index", "timeline", "detail"]).default("index").describe("Progressive detail level."),
      limit: z.number().int().min(1).max(30).default(8),
    },
    async ({ query, depth, limit }) => {
      const config = loadConfig(repoRoot);
      const db = new ContextIndexDb(repoRoot, config);
      let matches;
      try {
        matches = db.searchHistory(query, limit);
      } finally {
        db.close();
      }

      if (matches.length === 0) {
        return { content: [{ type: "text", text: "No matching history summaries found." }] };
      }

      const formatted = matches.map((m) => {
        if (depth === "index") {
          return `- [${m.date}] (${m.id}) ${m.summary}`;
        }
        if (depth === "timeline") {
          return `- [${m.date}] (${m.id}, branch=${m.branch ?? "unknown"})\n  Summary: ${m.summary}\n  Files: ${m.touchedPaths.slice(0, 6).join(", ")}`;
        }
        return JSON.stringify(m, null, 2);
      });

      return {
        content: [{ type: "text", text: formatted.join("\n") }],
      };
    },
  );

  server.tool(
    "context_check",
    "Run deterministic repo checks (.context/checks) on the specified file paths.",
    {
      paths: z.array(z.string()).optional().describe("Specific file paths to check, or omit to check entire repo."),
    },
    async ({ paths }) => {
      const violations = runRepoChecks(repoRoot, paths);
      if (violations.length === 0) {
        return { content: [{ type: "text", text: "PASS: 0 check violations." }] };
      }
      const text = violations
        .map((v) => `FAIL [${v.checkId}] ${v.file}:${v.line} — ${v.message}${v.fixHint ? ` (Fix: ${v.fixHint})` : ""}`)
        .join("\n");
      return { content: [{ type: "text", text }] };
    },
  );

  return server;
}

export async function startMcpStdioServer(repoRoot: string): Promise<void> {
  const server = createContextMcpServer(repoRoot);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[context-layer] MCP stdio server ready for ${repoRoot}`);
}
