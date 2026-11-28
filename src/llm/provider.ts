import { execFileSync } from "node:child_process";
import { z } from "zod";
import { ContextConfig } from "../core/config.js";

export interface LlmCompletionResult<T> {
  data: T;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface LlmProvider {
  readonly name: string;
  readonly isAvailable: boolean;
  completeJson<T>(prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<LlmCompletionResult<T>>;
}

function extractJsonBlock(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const start = candidate.search(/[\[{]/);
  const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`LLM output did not contain valid JSON: ${candidate.slice(0, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

export class FastChecksOnlyProvider implements LlmProvider {
  readonly name = "none (fast-checks-only)";
  readonly isAvailable = false;

  async completeJson<T>(): Promise<LlmCompletionResult<T>> {
    throw new Error("LLM calls disabled in fast-checks-only mode (set llm.provider in .context/config.yaml).");
  }
}

export class ApiLlmProvider implements LlmProvider {
  readonly name: string;
  readonly isAvailable: boolean;
  private readonly vendor: "anthropic" | "openai" | "gemini";
  private readonly model: string;
  private readonly apiKey?: string;

  constructor(vendor: "anthropic" | "openai" | "gemini", model: string) {
    this.vendor = vendor;
    this.model = model;
    this.name = `api:${vendor}:${model}`;
    this.apiKey =
      vendor === "anthropic"
        ? process.env.ANTHROPIC_API_KEY
        : vendor === "openai"
          ? process.env.OPENAI_API_KEY
          : process.env.GEMINI_API_KEY;
    this.isAvailable = Boolean(this.apiKey);
  }

  async completeJson<T>(prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<LlmCompletionResult<T>> {
    if (!this.apiKey) {
      throw new Error(`Missing API key for ${this.vendor}. Set env var or switch llm.provider.`);
    }

    if (this.vendor === "anthropic") {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: 2048,
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
      const body = (await res.json()) as {
        content: Array<{ type: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = body.content.map((c) => c.text ?? "").join("\n");
      const inputTokens = body.usage?.input_tokens ?? 0;
      const outputTokens = body.usage?.output_tokens ?? 0;
      return {
        data: schema.parse(extractJsonBlock(text)),
        inputTokens,
        outputTokens,
        estimatedCostUsd: (inputTokens * 3 + outputTokens * 15) / 1_000_000,
      };
    }

    if (this.vendor === "openai") {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (!res.ok) throw new Error(`OpenAI API error ${res.status}: ${await res.text()}`);
      const body = (await res.json()) as {
        choices: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = body.choices[0]?.message?.content ?? "";
      const inputTokens = body.usage?.prompt_tokens ?? 0;
      const outputTokens = body.usage?.completion_tokens ?? 0;
      return {
        data: schema.parse(extractJsonBlock(text)),
        inputTokens,
        outputTokens,
        estimatedCostUsd: (inputTokens * 2.5 + outputTokens * 10) / 1_000_000,
      };
    }

    // Gemini REST API
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("\n") ?? "";
    const inputTokens = body.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = body.usageMetadata?.candidatesTokenCount ?? 0;
    return {
      data: schema.parse(extractJsonBlock(text)),
      inputTokens,
      outputTokens,
      estimatedCostUsd: (inputTokens * 1.25 + outputTokens * 5) / 1_000_000,
    };
  }
}

export class HeadlessCliLlmProvider implements LlmProvider {
  readonly name: string;
  readonly isAvailable: boolean;
  private readonly binary: "claude" | "codex";

  constructor(binary: "claude" | "codex") {
    this.binary = binary;
    this.name = `cli:${binary}`;
    try {
      execFileSync("which", [binary], { stdio: "ignore" });
      this.isAvailable = true;
    } catch {
      this.isAvailable = false;
    }
  }

  async completeJson<T>(prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<LlmCompletionResult<T>> {
    const args = this.binary === "claude"
      ? ["-p", prompt, "--output-format", "json"]
      : ["exec", prompt];
    const out = execFileSync(this.binary, args, {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
    let text = out;
    if (this.binary === "claude") {
      try {
        const envelope = JSON.parse(out) as { result?: string };
        if (typeof envelope.result === "string") text = envelope.result;
      } catch {
        // Fall through to direct JSON extraction
      }
    }
    return {
      data: schema.parse(extractJsonBlock(text)),
      inputTokens: Math.ceil(prompt.length / 4),
      outputTokens: Math.ceil(text.length / 4),
      estimatedCostUsd: 0,
    };
  }
}

export function createLlmProvider(config: ContextConfig): LlmProvider {
  if (config.llm.provider === "api") {
    return new ApiLlmProvider(config.llm.api_vendor, config.llm.model);
  }
  if (config.llm.provider === "claude-cli") {
    return new HeadlessCliLlmProvider("claude");
  }
  if (config.llm.provider === "codex-cli") {
    return new HeadlessCliLlmProvider("codex");
  }
  return new FastChecksOnlyProvider();
}
