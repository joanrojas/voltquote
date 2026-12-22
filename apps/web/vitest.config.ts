import { defineConfig } from "vitest/config";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// One folder per run, so parallel worktrees never share test data.
const storeDir = mkdtempSync(join(tmpdir(), "voltquote-web-test-"));
process.on("exit", () => rmSync(storeDir, { recursive: true, force: true }));

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    env: {
      VOLTQUOTE_STORE: "file",
      VOLTQUOTE_STORE_DIR: storeDir,
    },
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "../../src"),
      "@cursor/identity": resolve(__dirname, "../../cursor/identity.js"),
    },
  },
});
