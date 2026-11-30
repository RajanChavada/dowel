import { defineConfig } from "vitest/config";

// bench/ holds cloned benchmark repos with their own test suites.
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], testTimeout: 20_000 } });
