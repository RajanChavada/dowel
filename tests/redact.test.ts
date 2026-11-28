import { describe, it, expect } from "vitest";
import { redactSecrets } from "../src/capture/redact.js";

describe("redactSecrets", () => {
  it("redacts provider keys, GitHub tokens, AWS keys, JWTs, PEM blocks, and env secrets", () => {
    const sample = [
      "ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuv123456",
      "GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwx",
      "AWS_KEY=AKIAIOSFODNN7EXAMPLE",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "DB_PASSWORD='super_secret_prod_password_99'",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY-----",
      "Normal code line: const total = items.length;",
    ].join("\n");

    const res = redactSecrets(sample);

    expect(res.redactionCount).toBeGreaterThanOrEqual(6);
    expect(res.text).not.toContain("sk-ant-api03");
    expect(res.text).not.toContain("ghp_1234567890");
    expect(res.text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(res.text).not.toContain("eyJhbGciOiJIUzI1NiIs");
    expect(res.text).not.toContain("super_secret_prod_password_99");
    expect(res.text).not.toContain("MIIEpAIBAAKCAQEA1234567890");
    expect(res.text).toContain("Normal code line: const total = items.length;");
  });

  it("leaves normal source code untouched with zero redactions", () => {
    const clean = "export function sum(a: number, b: number): number { return a + b; }";
    const res = redactSecrets(clean);
    expect(res.redactionCount).toBe(0);
    expect(res.text).toBe(clean);
  });
});
