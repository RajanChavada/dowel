export interface RedactionResult {
  text: string;
  redactionCount: number;
  matchedRules: string[];
}

interface RedactionRule {
  name: string;
  regex: RegExp;
  replacement: string;
}

const REDACTION_RULES: RedactionRule[] = [
  {
    name: "private_key_block",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED:PRIVATE_KEY]",
  },
  {
    name: "anthropic_key",
    regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    replacement: "[REDACTED:ANTHROPIC_KEY]",
  },
  {
    name: "openai_key",
    regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: "[REDACTED:API_KEY]",
  },
  {
    name: "github_token",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    name: "aws_access_key",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED:AWS_KEY]",
  },
  {
    name: "slack_token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: "[REDACTED:SLACK_TOKEN]",
  },
  {
    name: "jwt_token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED:JWT]",
  },
  {
    name: "bearer_header",
    regex: /(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi,
    replacement: "$1[REDACTED:BEARER_TOKEN]",
  },
  {
    name: "env_secret_assignment",
    regex: /(\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]*\s*[:=]\s*["']?)([^\s"'`]{8,})(["']?)/gi,
    replacement: "$1[REDACTED:ENV_SECRET]$3",
  },
];

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const c of counts.values()) {
    const p = c / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Deterministic local secret redactor.
 * Must run BEFORE any summary write, remote upload, or LLM call.
 */
export function redactSecrets(input: string): RedactionResult {
  let text = input;
  let redactionCount = 0;
  const matchedSet = new Set<string>();

  for (const rule of REDACTION_RULES) {
    text = text.replace(rule.regex, (...args) => {
      redactionCount++;
      matchedSet.add(rule.name);
      if (rule.replacement.includes("$1")) {
        const g1 = args[1] ?? "";
        const g3 = args[3] ?? "";
        return rule.replacement.replace("$1", g1).replace("$3", g3);
      }
      return rule.replacement;
    });
  }

  // Catch standalone high-entropy key-like literals assigned in code/config
  text = text.replace(/(\b(?:key|secret|token|credential|auth)\s*[:=]\s*["'])([A-Za-z0-9+/=_-]{24,})(["'])/gi, (full, p1, val, p3) => {
    if (val.startsWith("[REDACTED:")) return full;
    if (shannonEntropy(val) >= 4.0) {
      redactionCount++;
      matchedSet.add("high_entropy_literal");
      return `${p1}[REDACTED:HIGH_ENTROPY]${p3}`;
    }
    return full;
  });

  return {
    text,
    redactionCount,
    matchedRules: [...matchedSet],
  };
}
