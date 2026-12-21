import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALL_FALSE,
  ALL_TRUE,
  classifyFromArgs,
  classifyPaths,
  listChangedFiles,
  main,
  matchesPattern,
  parseArgs,
} from "./ci-path-filter.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = join(repoRoot, "scripts", "ci-path-filter.mjs");

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function initRepo(dir) {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "ci@voltquote.test"]);
  git(dir, ["config", "user.name", "VoltQuote CI"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(dir, "README.md"), "base\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "base"]);
  return dir;
}

describe("matchesPattern", () => {
  it("matches directory prefixes and nested files", () => {
    assert.equal(matchesPattern("agents/windows-sync-agent/go.mod", "agents/windows-sync-agent/**"), true);
    assert.equal(matchesPattern("agents/windows-sync-agent", "agents/windows-sync-agent/**"), true);
    assert.equal(matchesPattern("agents/other/go.mod", "agents/windows-sync-agent/**"), false);
  });

  it("matches suffix globs and nested next.config files", () => {
    assert.equal(matchesPattern("scripts/db-migrate.sh", "scripts/db-migrate*"), true);
    assert.equal(matchesPattern("scripts/db-migrate-extra.sh", "scripts/db-migrate*"), true);
    assert.equal(matchesPattern("scripts/dev-bootstrap.sh", "scripts/db-migrate*"), false);
    assert.equal(matchesPattern("next.config.ts", "next.config.*"), true);
    assert.equal(matchesPattern("apps/web/next.config.ts", "next.config.*"), true);
    assert.equal(matchesPattern("next.config", "next.config.*"), false);
    assert.equal(matchesPattern("tsconfig.json", "tsconfig*.json"), true);
    assert.equal(matchesPattern("tsconfig.base.json", "tsconfig*.json"), true);
    assert.equal(matchesPattern("playwright.config.ts", "playwright.config.*"), true);
    assert.equal(matchesPattern("playwright.hosted.config.ts", "playwright.config.*"), false);
    assert.equal(matchesPattern("playwright.hosted.config.ts", "playwright.*.config.*"), true);
    assert.equal(matchesPattern("apps/web/playwright.hosted.config.ts", "playwright.*.config.*"), true);
    assert.equal(matchesPattern("middleware.ts", "middleware.*"), true);
  });

  it("normalizes Windows separators", () => {
    assert.equal(matchesPattern("src\\lib\\tenant.ts", "src/lib/**"), true);
  });
});

describe("classifyPaths", () => {
  it("returns all false for an empty or docs-only change set", () => {
    assert.deepEqual(classifyPaths([]), ALL_FALSE);
    assert.deepEqual(classifyPaths(["README.md", "docs/notes.md"]), ALL_FALSE);
  });

  it("flags windows_sync only for the Go agent, CI workflow, or classifier", () => {
    assert.deepEqual(classifyPaths(["agents/windows-sync-agent/internal/syncer/syncer.go"]), {
      postgres_rls: false,
      playwright_e2e: false,
      windows_sync: true,
    });
    assert.equal(classifyPaths([".github/workflows/ci.yml"]).windows_sync, true);
    assert.equal(classifyPaths(["scripts/ci-path-filter.mjs"]).windows_sync, true);
    assert.equal(classifyPaths([".github/workflows/auto-merge.yml"]).windows_sync, false);
  });

  it("flags postgres_rls for schema, migrations runner, ERP connectors, API, and tenant libs", () => {
    for (const file of [
      "packages/schema/migrations/003_rls.sql",
      "scripts/db-migrate.sh",
      "services/erp-connectors/src/ingest/service.ts",
      "app/api/rfqs/route.ts",
      "src/lib/tenant.ts",
      "src/lib/demo-session.ts",
      "apps/web/src/lib/demo-session.ts",
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "tsconfig.base.json",
      "apps/web/tsconfig.json",
      "middleware.ts",
      "middleware.js",
      "cursor/identity.js",
    ]) {
      assert.equal(classifyPaths([file]).postgres_rls, true, file);
    }
    assert.equal(classifyPaths(["app/page.tsx"]).postgres_rls, false);
  });

  it("flags postgres_rls for Postgres-backed web tests only", () => {
    for (const file of [
      "apps/web/test/em-03-email-threading-pg.test.ts",
      "apps/web/test/lost-sales-pg.test.ts",
      "apps/web/test/workspace-seed-pg.test.ts",
      "apps\\web\\test\\new-table-pg.test.ts",
    ]) {
      assert.equal(classifyPaths([file]).postgres_rls, true, file);
    }
    for (const file of [
      "apps/web/test/em-03-email-threading.test.ts",
      "apps/web/test/pg.test.ts",
      "apps/web/test/nested/x-pg.test.ts",
      "apps/web/test/x-pg.test.tsx",
      "packages/pricing/test/x-pg.test.ts",
    ]) {
      assert.equal(classifyPaths([file]).postgres_rls, false, file);
    }
    assert.equal(classifyPaths(["src/components/erp-order-panel.tsx"]).postgres_rls, false);
    assert.equal(classifyPaths(["packages/pricing/src/engine.ts"]).postgres_rls, false);
    assert.equal(classifyPaths(["services/ai-matching/src/match.ts"]).postgres_rls, false);
  });

  it("flags playwright_e2e for web, packages, services, tests, and Next config", () => {
    for (const file of [
      "app/page.tsx",
      "src/components/erp-order-panel.tsx",
      "apps/web/package.json",
      "packages/pricing/src/engine.ts",
      "services/ai-matching/src/match.ts",
      "tests/e2e/quote-flow.spec.ts",
      "next.config.ts",
      "apps/web/next.config.ts",
      "playwright.config.ts",
      "playwright.hosted.config.ts",
      "src/lib/demo-session.ts",
      "apps/web/src/lib/demo-session.ts",
      "tailwind.config.ts",
      "postcss.config.mjs",
      "tsconfig.json",
      "tsconfig.base.json",
      "middleware.ts",
      "cursor/identity.js",
      "package.json",
    ]) {
      assert.equal(classifyPaths([file]).playwright_e2e, true, file);
    }
    assert.equal(classifyPaths(["agents/windows-sync-agent/go.mod"]).playwright_e2e, false);
    assert.equal(classifyPaths(["AGENTS.md"]).playwright_e2e, false);
  });

  it("treats CI workflow and classifier edits as full-suite changes", () => {
    assert.deepEqual(classifyPaths([".github/workflows/ci.yml"]), ALL_TRUE);
    assert.deepEqual(classifyPaths(["scripts/ci-path-filter.mjs"]), ALL_TRUE);
  });
});

describe("classifyFromArgs", () => {
  it("fail-safes to the full suite on push", () => {
    const result = classifyFromArgs(parseArgs(["--event", "push"]));
    assert.deepEqual(result.flags, ALL_TRUE);
    assert.equal(result.reason, "push");
  });

  it("fail-safes to the full suite when git diff fails or SHAs are incomplete", () => {
    const failed = classifyFromArgs(parseArgs(["--base", "deadbeef", "--head", "cafebabe"]), {
      cwd: repoRoot,
    });
    assert.deepEqual(failed.flags, ALL_TRUE);
    assert.equal(failed.reason, "git-diff-failed");

    const missing = classifyFromArgs(parseArgs(["--base", "abc123"]));
    assert.deepEqual(missing.flags, ALL_TRUE);
    assert.equal(missing.reason, "missing-sha");
  });

  it("fail-safes to the full suite when no paths or SHAs are provided", () => {
    const result = classifyFromArgs(parseArgs([]));
    assert.deepEqual(result.flags, ALL_TRUE);
    assert.equal(result.reason, "no-input");
  });

  it("classifies an explicit file list", () => {
    const result = classifyFromArgs(parseArgs(["--files", "README.md", "src/lib/http.ts"]));
    assert.deepEqual(result.flags, {
      postgres_rls: true,
      playwright_e2e: true,
      windows_sync: false,
    });
  });
});

describe("git diff integration", () => {
  it("classifies files changed between two commits", () => {
    withTempDir("ci-path-filter-", (dir) => {
      initRepo(dir);
      const base = git(dir, ["rev-parse", "HEAD"]);
      mkdirSync(join(dir, "src", "lib"), { recursive: true });
      writeFileSync(join(dir, "src", "lib", "tenant.ts"), "export {}\n");
      git(dir, ["add", "src/lib/tenant.ts"]);
      git(dir, ["commit", "-m", "tenant"]);
      const head = git(dir, ["rev-parse", "HEAD"]);

      const listed = listChangedFiles(base, head, dir);
      assert.equal(listed.ok, true);
      assert.deepEqual(listed.files, ["src/lib/tenant.ts"]);

      const classified = classifyFromArgs(parseArgs(["--base", base, "--head", head]), { cwd: dir });
      assert.equal(classified.reason, "git-diff");
      assert.deepEqual(classified.flags, {
        postgres_rls: true,
        playwright_e2e: true,
        windows_sync: false,
      });
    });
  });

  it("keeps non-ASCII paths unquoted so glob matching still fires", () => {
    withTempDir("ci-path-filter-utf8-", (dir) => {
      initRepo(dir);
      const base = git(dir, ["rev-parse", "HEAD"]);
      mkdirSync(join(dir, "src", "lib"), { recursive: true });
      writeFileSync(join(dir, "src", "lib", "café.ts"), "export {}\n");
      git(dir, ["add", "src/lib/café.ts"]);
      git(dir, ["commit", "-m", "utf8"]);
      const head = git(dir, ["rev-parse", "HEAD"]);

      const listed = listChangedFiles(base, head, dir);
      assert.equal(listed.ok, true);
      assert.deepEqual(listed.files, ["src/lib/café.ts"]);
      assert.equal(classifyPaths(listed.files).postgres_rls, true);
    });
  });
});

describe("CLI", () => {
  it("prints JSON and writes GITHUB_OUTPUT flags", () => {
    withTempDir("ci-path-filter-out-", (dir) => {
      const outputPath = join(dir, "github-output");
      writeFileSync(outputPath, "");

      const stdout = execFileSync(process.execPath, [scriptPath, "README.md"], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: outputPath },
      });
      const payload = JSON.parse(stdout);
      assert.equal(payload.postgres_rls, false);
      assert.equal(payload.playwright_e2e, false);
      assert.equal(payload.windows_sync, false);

      const output = readFileSync(outputPath, "utf8");
      assert.match(output, /^postgres_rls=false$/m);
      assert.match(output, /^playwright_e2e=false$/m);
      assert.match(output, /^windows_sync=false$/m);
    });
  });

  it("writes all-true GITHUB_OUTPUT flags for --event push", () => {
    withTempDir("ci-path-filter-push-", (dir) => {
      const outputPath = join(dir, "github-output");
      writeFileSync(outputPath, "");
      execFileSync(process.execPath, [scriptPath, "--event", "push"], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: outputPath },
      });
      const output = readFileSync(outputPath, "utf8");
      assert.match(output, /^postgres_rls=true$/m);
      assert.match(output, /^playwright_e2e=true$/m);
      assert.match(output, /^windows_sync=true$/m);
    });
  });

  it("classifies the QA repro paths as safety and E2E relevant", () => {
    const configs = JSON.parse(
      execFileSync(process.execPath, [scriptPath, "playwright.config.ts", "tailwind.config.ts", "postcss.config.mjs", "tsconfig.json"], {
        encoding: "utf8",
      }),
    );
    assert.equal(configs.playwright_e2e, true);
    assert.equal(configs.postgres_rls, true);

    const hostedPlaywright = JSON.parse(
      execFileSync(process.execPath, [scriptPath, "playwright.hosted.config.ts"], {
        encoding: "utf8",
      }),
    );
    assert.equal(hostedPlaywright.playwright_e2e, true);

    const demoSession = JSON.parse(
      execFileSync(process.execPath, [scriptPath, "src/lib/demo-session.ts"], {
        encoding: "utf8",
      }),
    );
    assert.equal(demoSession.playwright_e2e, true);
    assert.equal(demoSession.postgres_rls, true);

    const auth = JSON.parse(
      execFileSync(process.execPath, [scriptPath, "middleware.ts", "cursor/identity.js"], {
        encoding: "utf8",
      }),
    );
    assert.equal(auth.postgres_rls, true);
    assert.equal(auth.playwright_e2e, true);
  });

  it("keeps main() testable without spawning", () => {
    const logs = [];
    const original = console.log;
    console.log = (value) => logs.push(String(value));
    try {
      const code = main(["agents/windows-sync-agent/go.mod"], { githubOutput: "" });
      assert.equal(code, 0);
    } finally {
      console.log = original;
    }
    const payload = JSON.parse(logs.join("\n"));
    assert.equal(payload.windows_sync, true);
    assert.equal(payload.postgres_rls, false);
  });
});
