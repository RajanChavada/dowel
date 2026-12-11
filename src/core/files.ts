import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

/** Readers see the old bytes or the new ones, never a torn write. */
export function writeFileAtomic(file: string, data: string): void {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, data, "utf8");
  fs.renameSync(tmp, file);
}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** sha256 hex of a file's bytes; undefined when it cannot be read. */
export function fileSha256(absPath: string): string | undefined {
  try {
    return sha256(fs.readFileSync(absPath));
  } catch {
    return undefined;
  }
}

export function isFile(full: string): boolean {
  try {
    return fs.statSync(full).isFile();
  } catch {
    return false;
  }
}

/** A file name stem that stays inside its folder; the hash of the exact name keeps distinct names apart, even on case-insensitive disks. */
export function safeFileStem(name: string): string {
  return `${name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 64)}-${sha256(name).slice(0, 16)}`;
}
