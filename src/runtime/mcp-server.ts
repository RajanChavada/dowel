import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig } from "../core/config.js";
import { DenialLedger, denialLedgerPath } from "../core/denials.js";
import { ContextIndexDb } from "../core/index-db.js";
import { writeLesson } from "../core/lessons.js";
import { LessonKindSchema } from "../core/schemas.js";
import { FileHotBlackboard, HotBlackboardNote } from "../core/store.js";
import { buildTeamReport, renderTeamReportMarkdown, renderTeamReportText } from "../core/team-view.js";
import { resolveSwarmContext } from "../core/worktree-swarm.js";
import { redactSecrets } from "../capture/redact.js";
import { runRepoChecks } from "../engine/check-runner.js";
import { assembleJitContext } from "./router.js";
import { VERSION } from "../version.js";

export interface McpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<{ content: Array<{ type: "text"; text: string }> }>;
}

function slugifyId(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "proposed-lesson"
  );
}

/**
 * Core MCP tool implementations shared identically between stdio (Claude Code, Cursor, Codex, local Hermes)
 * and HTTP JSON-RPC (cloud Grok Bot VMs and remote assistant profiles).
 */
export function buildContextMcpTools(repoRoot: string): McpToolSpec[] {
  const absRoot = path.resolve(repoRoot);

  return [
    {
      name: "context_pull",
      description:
        "Pull surgical, token-budgeted repo invariants, path-scoped lessons, and active swarm notes for specific files.",
      inputSchema: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" }, minItems: 1 },
          include_always: { type: "boolean" },
          token_budget: { type: "integer", minimum: 1 },
        },
        required: ["paths"],
      },
      execute: async (raw) => {
        const parsed = z
          .object({
            paths: z.array(z.string()).min(1),
            include_always: z.boolean().optional(),
            token_budget: z.number().int().positive().optional(),
          })
          .parse(raw);
        const config = loadConfig(absRoot);
        const db = new ContextIndexDb(absRoot, config);
        try {
          await db.syncFromDisk(absRoot, config);
        } finally {
          db.close();
        }
        const result = await assembleJitContext({
          repoRoot: absRoot,
          config,
          paths: parsed.paths,
          includeAlways: parsed.include_always ?? false,
          tokenBudget: parsed.token_budget,
        });
        return {
          content: [{ type: "text", text: result.formattedText || "No scoped lessons matched the requested paths." }],
        };
      },
    },
    {
      name: "context_history",
      description:
        "Query verbatim redacted Warm session summaries (Claude Code, Codex, Cursor) with progressive disclosure (index -> timeline -> detail).",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string" },
          depth: { type: "string", enum: ["index", "timeline", "detail"], default: "index" },
          limit: { type: "integer", minimum: 1, maximum: 30, default: 8 },
        },
        required: ["query"],
      },
      execute: async (raw) => {
        const parsed = z
          .object({
            query: z.string(),
            depth: z.enum(["index", "timeline", "detail"]).default("index"),
            limit: z.number().int().min(1).max(30).default(8),
          })
          .parse(raw);
        const config = loadConfig(absRoot);
        const db = new ContextIndexDb(absRoot, config);
        let matches;
        try {
          await db.syncFromDisk(absRoot, config);
          matches = db.searchHistory(parsed.query, parsed.limit);
        } finally {
          db.close();
        }
        if (matches.length === 0) {
          return { content: [{ type: "text", text: "No matching history summaries found." }] };
        }
        const formatted = matches.map((m) => {
          if (parsed.depth === "index") return `- [${m.date}] (${m.id}) ${m.summary}`;
          if (parsed.depth === "timeline") {
            return `- [${m.date}] (${m.id}, branch=${m.branch ?? "unknown"}, agent=${m.agent})\n  Summary: ${m.summary}\n  Files: ${m.touchedPaths.slice(0, 6).join(", ")}`;
          }
          return JSON.stringify(m, null, 2);
        });
        return { content: [{ type: "text", text: formatted.join("\n") }] };
      },
    },
    {
      name: "context_check",
      description: "Run deterministic repo checks (.context/checks) on specified file paths or the entire repo.",
      inputSchema: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" } },
        },
      },
      execute: async (raw) => {
        const parsed = z.object({ paths: z.array(z.string()).optional() }).parse(raw);
        const violations = runRepoChecks(absRoot, parsed.paths?.length ? parsed.paths : undefined);
        if (violations.length === 0) {
          return { content: [{ type: "text", text: "PASS: 0 check violations." }] };
        }
        const text = violations
          .map((v) => `${v.severity === "warning" ? "WARN" : "FAIL"} [${v.checkId}] ${v.file}:${v.line} — ${v.message}${v.fixHint ? ` (Fix: ${v.fixHint})` : ""}`)
          .join("\n");
        return { content: [{ type: "text", text }] };
      },
    },
    {
      name: "context_denials",
      description: "List recorded hook denials and their resolutions from the denial ledger, oldest first.",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
          path: { type: "string", description: "Repo-relative posix path to filter by." },
          open_only: { type: "boolean", default: false },
        },
      },
      execute: async (raw) => {
        const parsed = z
          .object({
            limit: z.number().int().min(1).max(100).default(20),
            path: z.string().optional(),
            open_only: z.boolean().default(false),
          })
          .parse(raw);
        const ledger = new DenialLedger(denialLedgerPath(absRoot, loadConfig(absRoot)));
        const records = parsed.open_only
          ? ledger.openDenials(parsed.path)
          : ledger.read().filter((r) => !parsed.path || r.path === parsed.path);
        if (records.length === 0) {
          return { content: [{ type: "text", text: "No denials recorded." }] };
        }
        const text = records
          .slice(-parsed.limit)
          .map((r) => {
            const meta = [["source", r.source], ["tool", r.tool], ["session", r.sessionId], ["agent", r.agent]]
              .filter(([, v]) => v !== undefined)
              .map(([k, v]) => `${k}=${v}`)
              .join(", ");
            const head =
              r.kind === "denied"
                ? `DENIED [${r.ruleId}] ${r.path}${r.attempt ? ` attempt ${r.attempt}` : ""}`
                : `RESOLVED [${r.ruleId}] ${r.path}`;
            return `- ${r.at} ${head} (${meta})`;
          })
          .join("\n");
        return { content: [{ type: "text", text }] };
      },
    },
    {
      name: "context_team",
      description:
        "Inspect enforced deterministic checks, committed lessons, verbatim evidence counts, expiry dates, and latest DevSim ratchet verdict (ideal for Hermes & Grok Bot briefs).",
      inputSchema: {
        type: "object",
        properties: {
          format: { type: "string", enum: ["markdown", "text", "json"], default: "markdown" },
        },
      },
      execute: async (raw) => {
        const parsed = z.object({ format: z.enum(["markdown", "text", "json"]).default("markdown") }).parse(raw);
        const config = loadConfig(absRoot);
        const report = buildTeamReport(absRoot, config);
        const text =
          parsed.format === "json"
            ? JSON.stringify(report, null, 2)
            : parsed.format === "text"
              ? renderTeamReportText(report)
              : renderTeamReportMarkdown(report);
        return { content: [{ type: "text", text }] };
      },
    },
    {
      name: "context_propose_lesson",
      description:
        "Propose a new git-diffable candidate lesson (.context/lessons/<id>.md) from an external assistant (Hermes, Grok Bot, Slack/PR notes). Secrets are redacted locally; never mutates source code.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Optional kebab-case lesson ID (auto-derived from rule if omitted)." },
          kind: { type: "string", enum: ["less_of_y", "more_of_x", "add_z"], default: "less_of_y" },
          scope: { type: "array", items: { type: "string" }, minItems: 1 },
          rule: { type: "string", minLength: 5 },
          why: { type: "string", minLength: 5 },
          verbatim_quote: { type: "string", description: "Exact verbatim quote or decision text." },
          source: { type: "string", default: "assistant" },
        },
        required: ["scope", "rule", "why"],
      },
      execute: async (raw) => {
        const parsed = z
          .object({
            id: z.string().regex(/^[a-z0-9-]+$/).optional(),
            kind: LessonKindSchema.default("less_of_y"),
            scope: z.array(z.string().min(1)).min(1),
            rule: z.string().min(5),
            why: z.string().min(5),
            verbatim_quote: z.string().optional(),
            source: z.string().min(1).default("assistant"),
          })
          .parse(raw);

        const config = loadConfig(absRoot);
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        const expires = new Date(now.getTime() + config.promotion.lesson_expiry_days * 86_400_000)
          .toISOString()
          .slice(0, 10);

        const ruleRed = redactSecrets(parsed.rule);
        const whyRed = redactSecrets(parsed.why);
        const quoteRed = parsed.verbatim_quote ? redactSecrets(parsed.verbatim_quote) : null;
        const totalRedactions = ruleRed.redactionCount + whyRed.redactionCount + (quoteRed?.redactionCount ?? 0);

        const id = parsed.id ?? slugifyId(ruleRed.text);
        const lesson = writeLesson(
          absRoot,
          {
            id,
            kind: parsed.kind,
            scope: parsed.scope,
            recurrence: 1,
            status: "candidate",
            sources: [{ type: "session", ref: `assistant:${parsed.source}`, date: today }],
            created: today,
            expires,
          },
          {
            rule: ruleRed.text,
            why: whyRed.text,
            verbatimEvidence: quoteRed ? [`[${today} ${parsed.source}] ${quoteRed.text}`] : undefined,
          },
        );

        const db = new ContextIndexDb(absRoot, config);
        try {
          await db.syncFromDisk(absRoot, config);
        } finally {
          db.close();
        }

        return {
          content: [
            {
              type: "text",
              text: `Proposed candidate lesson "${lesson.id}" at ${path.relative(absRoot, lesson.filePath)} (status=candidate, redactions=${totalRedactions}). Review in git diff or run \`dowel distill --promote\` once recurring.`,
            },
          ],
        };
      },
    },
    {
      name: "context_post_note",
      description:
        "Publish a live spec/contract note onto an active coding swarm blackboard so running parallel agents (Claude Code, Codex, Cursor) receive it on their next tool call.",
      inputSchema: {
        type: "object",
        properties: {
          fact: { type: "string", minLength: 3 },
          kind: { type: "string", enum: ["claim", "interface_change", "pitfall", "handoff"], default: "interface_change" },
          author: { type: "string", default: "assistant" },
          paths: { type: "array", items: { type: "string" }, default: [] },
        },
        required: ["fact"],
      },
      execute: async (raw) => {
        const parsed = z
          .object({
            fact: z.string().min(3),
            kind: z.enum(["claim", "interface_change", "pitfall", "handoff"]).default("interface_change"),
            author: z.string().min(1).default("assistant"),
            paths: z.array(z.string()).default([]),
          })
          .parse(raw);

        const swarmCtx = resolveSwarmContext(absRoot);
        if (!swarmCtx.blackboardPath) {
          return {
            content: [
              {
                type: "text",
                text: "No active swarm blackboard found for this repo (run `dowel swarm spawn` / `dowel swarm join` or set CTX_BLACKBOARD).",
              },
            ],
          };
        }

        const config = loadConfig(absRoot);
        const red = redactSecrets(parsed.fact);
        const ttlMs = config.storage.hot_blackboard.default_ttl_minutes * 60_000;
        const note = await new FileHotBlackboard(swarmCtx.blackboardPath).publish({
          swarmRun: swarmCtx.swarmId ?? path.basename(swarmCtx.blackboardPath),
          author: parsed.author,
          paths: parsed.paths,
          kind: parsed.kind as HotBlackboardNote["kind"],
          fact: red.text,
          expiresAt: new Date(Date.now() + ttlMs).toISOString(),
        });

        return {
          content: [
            {
              type: "text",
              text: `Posted live note #${note.seq} to swarm "${note.swarmRun}" as "${note.author}" (redactions=${red.redactionCount}).`,
            },
          ],
        };
      },
    },
  ];
}

export function createContextMcpServer(repoRoot: string): McpServer {
  const server = new McpServer({
    name: "dowel",
    version: VERSION,
  });

  const tools = buildContextMcpTools(repoRoot);
  const byName = new Map(tools.map((t) => [t.name, t]));

  server.tool(
    "context_pull",
    byName.get("context_pull")!.description,
    {
      paths: z.array(z.string()).min(1).describe("Relative or absolute file paths being inspected or edited."),
      include_always: z.boolean().optional().describe("Include always-on repo constitution (default false)."),
      token_budget: z.number().int().positive().optional().describe("Override max tokens for returned context."),
    },
    (args) => byName.get("context_pull")!.execute(args),
  );

  server.tool(
    "context_history",
    byName.get("context_history")!.description,
    {
      query: z.string().describe("Search query (topic, file path, error, or empty for most recent)."),
      depth: z.enum(["index", "timeline", "detail"]).default("index").describe("Progressive detail level."),
      limit: z.number().int().min(1).max(30).default(8),
    },
    (args) => byName.get("context_history")!.execute(args),
  );

  server.tool(
    "context_check",
    byName.get("context_check")!.description,
    {
      paths: z.array(z.string()).optional().describe("Specific file paths to check, or omit to check entire repo."),
    },
    (args) => byName.get("context_check")!.execute(args),
  );

  server.tool(
    "context_denials",
    byName.get("context_denials")!.description,
    {
      limit: z.number().int().min(1).max(100).default(20).describe("Max records to return (most recent)."),
      path: z.string().optional().describe("Repo-relative posix path to filter by."),
      open_only: z.boolean().default(false).describe("Only the latest unresolved denial per rule and path."),
    },
    (args) => byName.get("context_denials")!.execute(args),
  );

  server.tool(
    "context_team",
    byName.get("context_team")!.description,
    {
      format: z.enum(["markdown", "text", "json"]).default("markdown").describe("Output format."),
    },
    (args) => byName.get("context_team")!.execute(args),
  );

  server.tool(
    "context_propose_lesson",
    byName.get("context_propose_lesson")!.description,
    {
      id: z.string().regex(/^[a-z0-9-]+$/).optional().describe("Optional kebab-case lesson ID."),
      kind: LessonKindSchema.default("less_of_y"),
      scope: z.array(z.string().min(1)).min(1).describe("File path globs this rule applies to."),
      rule: z.string().min(5).describe("Concise actionable rule statement."),
      why: z.string().min(5).describe("Why this rule matters."),
      verbatim_quote: z.string().optional().describe("Exact verbatim quote from chat/PR/user."),
      source: z.string().min(1).default("assistant").describe("Assistant name (e.g. hermes, grokbot)."),
    },
    (args) => byName.get("context_propose_lesson")!.execute(args),
  );

  server.tool(
    "context_post_note",
    byName.get("context_post_note")!.description,
    {
      fact: z.string().min(3).describe("Exact interface or spec note for running coding agents."),
      kind: z.enum(["claim", "interface_change", "pitfall", "handoff"]).default("interface_change"),
      author: z.string().min(1).default("assistant"),
      paths: z.array(z.string()).default([]),
    },
    (args) => byName.get("context_post_note")!.execute(args),
  );

  return server;
}

export async function startMcpStdioServer(repoRoot: string): Promise<void> {
  const server = createContextMcpServer(repoRoot);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[dowel] MCP stdio server ready for ${repoRoot}`);
}

export interface HttpMcpHandle {
  server: http.Server;
  url: string;
  port: number;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 1024 * 1024;
/** Socket addresses that mean the connection arrived over loopback, whatever name the server was bound by. */
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * Resolves the request body, or `null` once it exceeds `limit` bytes. The remainder is drained
 * unbuffered rather than the socket destroyed, so the client reads the 413 instead of a reset.
 */
function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limit) {
        req.off("data", onData);
        req.off("end", onEnd);
        req.resume();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => resolve(Buffer.concat(chunks));
    req.on("data", onData);
    req.on("end", onEnd);
    req.once("error", reject);
  });
}

/**
 * Lightweight zero-dependency MCP HTTP JSON-RPC 2.0 server (`POST /mcp`, `GET /health`).
 * Enables cloud assistants (such as xAI Grok Bot VMs) or remote Hermes profiles to query
 * coding history/enforcement reports and submit candidate lessons or live swarm notes.
 * Every request needs the Bearer token. Requests carrying `Origin` (browsers) are refused, and a
 * request that arrived over loopback also needs a loopback `Host` with this port (DNS rebinding).
 */
export async function startMcpHttpServer(options: {
  repoRoot: string;
  port?: number;
  host?: string;
  token?: string;
}): Promise<HttpMcpHandle> {
  const authToken = options.token || process.env.DOWEL_MCP_TOKEN;
  if (!authToken) throw new Error("--http needs --token or DOWEL_MCP_TOKEN");
  const expectedAuth = Buffer.from(`Bearer ${authToken}`);
  const absRoot = path.resolve(options.repoRoot);
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 4318;
  const tools = buildContextMcpTools(absRoot);
  const byName = new Map(tools.map((t) => [t.name, t]));

  const sendJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  };

  const isAuthorized = (header: string | undefined): boolean => {
    const given = Buffer.from(header ?? "");
    return given.length === expectedAuth.length && crypto.timingSafeEqual(given, expectedAuth);
  };

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (req.headers.origin !== undefined) {
      sendJson(res, 403, { error: "Forbidden: requests with an Origin header are not accepted" });
      return;
    }

    const { localAddress, localPort } = req.socket;
    if (localAddress && LOOPBACK_ADDRESSES.has(localAddress)) {
      const givenHost = (req.headers.host ?? "").toLowerCase();
      if (!["127.0.0.1", "localhost", "[::1]"].some((name) => givenHost === `${name}:${localPort}`)) {
        sendJson(res, 403, { error: "Forbidden: Host header does not match this loopback server" });
        return;
      }
    }

    if (!isAuthorized(req.headers.authorization)) {
      sendJson(res, 401, { error: "Unauthorized: invalid or missing Bearer token" });
      return;
    }

    if (req.method === "GET" && req.url === "/health") {
      const cfg = loadConfig(absRoot);
      sendJson(res, 200, {
        ok: true,
        name: "dowel",
        version: VERSION,
        repo: cfg.repo,
        tools: tools.map((t) => t.name),
      });
      return;
    }

    if (req.method === "POST" && (req.url === "/mcp" || req.url === "/")) {
      const raw = await readBody(req, MAX_BODY_BYTES);
      if (!raw) {
        sendJson(res, 413, { error: "Payload too large: request body exceeds 1 MiB" });
        return;
      }
      let body: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }

      const id = body.id ?? null;
      const method = body.method ?? "";
      try {
        if (method === "initialize") {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "dowel", version: VERSION },
            },
          });
          return;
        }
        if (method === "notifications/initialized" || method === "ping") {
          sendJson(res, 200, { jsonrpc: "2.0", id, result: {} });
          return;
        }
        if (method === "tools/list") {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id,
            result: {
              tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
            },
          });
          return;
        }
        if (method === "tools/call") {
          const toolName = String(body.params?.name ?? "");
          const toolArgs = (body.params?.arguments ?? {}) as Record<string, unknown>;
          const tool = byName.get(toolName);
          if (!tool) {
            sendJson(res, 200, {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Unknown tool: ${toolName}` },
            });
            return;
          }
          const result = await tool.execute(toolArgs);
          sendJson(res, 200, { jsonrpc: "2.0", id, result });
          return;
        }
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      } catch (err) {
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found. Use GET /health or POST /mcp." });
  };

  // requireHostHeader off: a request with no Host reaches the loopback check and gets its 403, not the parser's 400
  const server = http.createServer({ requireHostHeader: false }, (req, res) => {
    handleRequest(req, res).catch((err: unknown) => {
      // a client that hung up mid-body has no one left to answer
      if ((err as NodeJS.ErrnoException)?.code === "ECONNRESET") {
        res.destroy();
        return;
      }
      console.error(`[dowel] MCP HTTP ${req.method} ${req.url} failed: ${err instanceof Error ? err.message : String(err)}`);
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: "Internal server error" });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}/mcp`;

  return {
    server,
    url,
    port: actualPort,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
