import fs from "node:fs";

/**
 * Appends one JSON line to $CTX_HOOK_LOG (no-op when unset). The replay harness sets it to prove
 * hooks fired and to measure their latency; a "start" without an "end" is a hung or killed hook.
 */
export function logHookEvent(entry: Record<string, unknown>): void {
  const logPath = process.env.CTX_HOOK_LOG;
  if (!logPath) return;
  try {
    fs.appendFileSync(logPath, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
  } catch {
    // auditing must never break the agent session
  }
}

/** The stdout line of a Stop that lets the agent finish without the full proof. Blocking again would loop to the host's cap. */
export function stopWithoutProof(parts: string[]): string {
  return JSON.stringify({ systemMessage: `[dowel] Finished without full proof: ${parts.join("; ")}.` });
}
