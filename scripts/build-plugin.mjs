#!/usr/bin/env node
// Bundles the CLI into plugin/dist/cli.mjs (or the path given as the first argument) so a marketplace install runs with no npm install.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const plugin = path.join(root, "plugin");
const outfile = process.argv[2] ? path.resolve(process.argv[2]) : path.join(plugin, "dist", "cli.mjs");
const MAX_BUNDLE = 1024 * 1024;
const MAX_FILE = 5 * 1024 * 1024;

await build({
  entryPoints: [path.join(root, "src", "cli", "index.ts")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  // typescript.js alone is over the 5 MiB per-file limit, so AST rules load the project's own copy at run time.
  external: ["typescript", "node:*"],
  // Bundled CommonJS dependencies call require() for node built-ins, which ESM output does not define.
  banner: { js: 'import { createRequire as __dowelCreateRequire } from "node:module";\nconst require = __dowelCreateRequire(import.meta.url);' },
  minify: true,
  legalComments: "none",
  logLevel: "warning",
});

const tooBig = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (fs.statSync(full).size > MAX_FILE) tooBig.push(path.relative(root, full));
  }
};
walk(plugin);

const bundleBytes = fs.statSync(outfile).size;
console.log(`${path.relative(root, outfile)}: ${bundleBytes} bytes`);
if (bundleBytes > MAX_BUNDLE) throw new Error(`${path.relative(root, outfile)} is ${bundleBytes} bytes, over the ${MAX_BUNDLE}-byte limit`);
if (tooBig.length > 0) throw new Error(`over the ${MAX_FILE}-byte per-file limit: ${tooBig.join(", ")}`);
