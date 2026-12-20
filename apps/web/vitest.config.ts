import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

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
      VOLTQUOTE_STORE_DIR: "/tmp/voltquote-web-test-store",
    },
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
      "@cursor/identity": resolve(__dirname, "../../cursor/identity.js"),
    },
  },
});
