// `dowel audit` precision and latency on 22 public repos at pinned commits, for docs/BENCHMARKS.md.
// Usage: npm run build && node evals/audit-corpus/run.mjs [cache dir] [runs=5]
// Prints every broken path and rule candidate with its source line; label each one by hand.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPOS = {
  "RooCodeInc/Roo-Code": "b867ec9145750d0ae1ff7f02d35406e9bf2a0b16",
  "anthropics/anthropic-sdk-typescript": "9d82dcc9543ea0772980ba8aa00ded6f878b02f6",
  "astral-sh/ruff": "9d55a798c9d4befec504ca24840ae571cca393d8",
  "biomejs/biome": "d4e1b8292df290c4bd1da69dbe3a8e8e3b78c9e9",
  "block/goose": "bcf21779dd7cfaa0ad5bee9c882d8de95044bd2f",
  "calcom/cal.com": "ae027bb70e694e2d2c44569f398d6cbcee0389b1",
  "denoland/fresh": "86d6cdeb331a719cf8b1c85bf5e43c8ffa889b3b",
  "excalidraw/excalidraw": "02fbf77ded170d9405ca7c4b94f30c4652d8278a",
  "getsentry/sentry-javascript": "af32e4e0e681d69165650fb59c0042d6bbae34ce",
  "langchain-ai/langchainjs": "53f11feeb316c36b972ef3d1ad864038bf198adb",
  "mastra-ai/mastra": "5c5c04b4505e03aeaa1697ed56d0dcdec3ada48e",
  "modelcontextprotocol/typescript-sdk": "afbf9de8303246c7af7a60fa5baa5c85fe6e20db",
  "openai/openai-agents-js": "08907ecd3b30c2f76d4fb08f9b57fbb585416a8b",
  "openai/openai-agents-python": "750c23c8442c3f974136137ed9c5fa293c2b1eed",
  "payloadcms/payload": "416685734f281012b1e98f5b7b5eabfcdf09c981",
  "pydantic/pydantic-ai": "46696bba2e10253bce9415bb338062788466ef9d",
  "sst/opencode": "e9b6e19e117a8ac483cc5ab90974ee1c802ba29a",
  "tldraw/tldraw": "e51ff9807f92406b208234311eaa6ff479ecacc7",
  "triggerdotdev/trigger.dev": "619b069d7241a055be57aedf402e53b70536210d",
  "trpc/trpc": "bde65728fd35d6d3cb21bc8cb7485798ea6b2316",
  "vercel/ai": "768cd3ac4d4940cfe989a32d48dd3701d2ab835e",
  "withastro/astro": "3a15f7f0e0aa239b7aefdc9b4e7936370d321a51",
};

const cli = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../dist/cli/index.js");
const cache = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), "dowel-audit-repos"));
const runs = Number(process.argv[3] ?? 5);
const home = fs.mkdtempSync(path.join(os.tmpdir(), "dowel-audit-home-"));
const times = [];
const findings = [];

for (const [slug, sha] of Object.entries(REPOS)) {
  const repo = path.join(cache, slug.replace("/", "_"));
  if (!fs.existsSync(path.join(repo, ".git"))) {
    fs.mkdirSync(repo, { recursive: true });
    for (const args of [["init", "-q"], ["fetch", "-q", "--depth", "1", `https://github.com/${slug}.git`, sha], ["checkout", "-q", "FETCH_HEAD"]]) {
      execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    }
  }
  let report;
  for (let i = 0; i < runs; i++) {
    const t = process.hrtime.bigint();
    const res = spawnSync(process.execPath, [cli, "audit", "--json", "--repo", repo], { encoding: "utf8", env: { ...process.env, CTX_HOME: home }, maxBuffer: 1 << 28 });
    times.push(Number(process.hrtime.bigint() - t) / 1e6);
    report = JSON.parse(res.stdout);
  }
  for (const f of report.findings.filter((x) => x.kind === "broken_path" || x.kind === "enforceable")) {
    const source = fs.readFileSync(path.join(repo, f.file), "utf8").split(/\r?\n/)[f.line - 1]?.trim();
    const what = f.kind === "broken_path" ? f.text : `${f.candidate.id} (${f.candidate.rule.type}, exclude ${JSON.stringify(f.candidate.exclude)})`;
    findings.push(`${f.kind === "broken_path" ? "path" : "rule"}  ${slug} ${f.file}:${f.line}  ${what}\n      ${source}`);
  }
}

const s = times.sort((a, b) => a - b);
const q = (pct) => Math.round(s[Math.max(0, Math.ceil((pct * s.length) / 100) - 1)]);
console.log(`audit latency: n=${s.length} median=${q(50)} ms p90=${q(90)} ms max=${Math.round(s[s.length - 1])} ms\n`);
console.log(findings.join("\n"));
fs.rmSync(home, { recursive: true, force: true });
