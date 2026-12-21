import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyPaths } from "../scripts/ci-path-filter.mjs";
import { checkScope, checkSensitive, isSensitivePath, parseMetadata } from "../scripts/pr-factory-guard.mjs";
import { buildReport, classifyPullRequest } from "../scripts/factory-watchdog.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const guard = "scripts/pr-factory-guard.mjs";
const watchdog = "scripts/factory-watchdog.mjs";

function cli(args: string[], input = "", body = "", status = 0) {
  const run = spawnSync(process.execPath, args, {
    cwd: root, input, encoding: "utf8", env: { ...process.env, PR_BODY: body },
  });
  assert.equal(run.status, status, run.stderr);
  return JSON.parse(run.stdout);
}

describe("PR factory sensitive paths", () => {
  it("protects the full contract, including named Playwright configs", () => {
    const configs = ["playwright.config.ts", "playwright.config.js", "playwright.hosted.config.ts",
      "playwright.hosted.config.js", "playwright.mobile.mx.config.mts", "playwright.ci.config.cjs"];
    for (const file of configs) assert.equal(classifyPaths([file]).playwright_e2e, true);
    const files = [...configs, "AGENTS.md", ".github/workflows/ci.yml", ".cursor/rules/test.mdc",
      "packages/schema/migrations/001.sql", "supabase/migrations/test.sql", "packages/schema/src/types.ts",
      "packages/pricing/src/index.ts", "scripts/ci-path-filter.mjs", "scripts/pr-factory-guard.mjs",
      "scripts/check-agents-md.mjs", "app/api/webhooks/whatsapp/route.ts", "src/lib/inbound/verify.ts",
      "app/api/auth/login/route.ts", "app/api/session/route.ts", "middleware.ts", "cursor/identity.dev.js",
      "apps/web/src/lib/demo-session.ts", "src\\lib\\demo-session.ts",
      ...["demo-session", "viewer-identity", "tenant", "pin-rate-limit", "approval-gates",
        "upload-limits", "pricing-bridge", "http"].map(name => "src/lib/" + name + ".ts")];
    assert.deepEqual(checkSensitive(files), { needsHumanReview: true, matchedFiles: files });
    for (const file of ["README.md", "packages/schema-old/x", "app/api/webhooks-evil/x",
      "playwright.a/b.config.ts", "playwright..config.js", "playwright.config.", "src/lib/help.ts"]) {
      assert.equal(isSensitivePath(file), false, file);
    }
    assert.deepEqual(cli([guard, "--check-sensitive"], "README.md\r\nAGENTS.md\n"),
      { needsHumanReview: true, matchedFiles: ["AGENTS.md"] });
  });

  it("uses the same guard for labeling and merging without shell body interpolation", () => {
    for (const file of ["auto-merge", "pr-factory-guardrails"]) {
      const yaml = readFileSync(join(root, ".github/workflows", file + ".yml"), "utf8");
      assert.ok(yaml.includes(guard) && yaml.includes("--check-sensitive") && yaml.includes("--check-scope"));
      assert.ok(yaml.includes("previous_filename"));
      assert.doesNotMatch(yaml, /playwright\.hosted\.config/);
      for (const line of yaml.split("\n").filter(line => /github\.event\.pull_request\.(body|title)/.test(line))) {
        assert.match(line, /^\s*PR_BODY: /);
      }
    }
  });
});

describe("PR metadata and scope", () => {
  it("reads a multiline footer and ignores unrelated prose", () => {
    const body = "## Summary\r\nFix CI\r\nOwner-Agent: VoltQuote Lead\r\nRun-ID: r-123\r\n" +
      "Allowed-Paths:\r\n  - scripts\\**, tests/*.ts,\r\n  AGENTS.md\r\n\r\n## Verification\n**";
    assert.deepEqual(cli([guard, "--parse-meta"], "", body), {
      ownerAgent: "VoltQuote Lead", runId: "r-123", allowedPaths: ["scripts/**", "tests/*.ts", "AGENTS.md"],
    });
  });
  it("treats hostile input as data and fails closed on empty or duplicate scopes", () => {
    const meta = parseMetadata("Owner-Agent: $(whoami)\nRun-ID: \x1b[31m\nAllowed-Paths: (a+)+$, [id].ts");
    assert.equal(meta.ownerAgent, null);
    assert.equal(meta.runId, null);
    assert.deepEqual(checkScope(["aaaa", "i.ts", "[id].ts"], meta.allowedPaths).outOfScope, ["aaaa", "i.ts"]);
    for (const body of ["Allowed-Paths: , ", "Allowed-Paths: docs/**\nAllowed-Paths: **"]) {
      assert.deepEqual(checkScope(["app/x"], parseMetadata(body).allowedPaths).outOfScope, ["app/x"]);
    }
    for (const body of ["", null, "Old PR without metadata"]) {
      assert.deepEqual(checkScope(["app/x"], parseMetadata(body).allowedPaths).outOfScope, []);
    }
  });
  it("anchors exact paths and segment globs, rejects traversal and reports every violation", () => {
    const paths = ["app/api/webhooks/**", "tests/*.ts", "src/**/file.*", "README.md", "a/[id]/route.ts"];
    const good = ["app\\api\\webhooks\\a\\b", "./tests/a.ts", "src/file.ts", "src/a/b/file.js",
      "README.md", "a/[id]/route.ts"];
    const bad = ["app/api/webhooks-evil/x", "app/api/webhooks/../auth/x", "tests/a/x.ts",
      "src/notfile.ts", "x/README.md", "README.md ", "a/i/route.ts", "/tests/x.ts"];
    assert.deepEqual(checkScope([...good, ...bad], paths).outOfScope, bad);
    assert.deepEqual(cli([guard, "--check-scope", "--files", ...good, ...bad], "",
      "Allowed-Paths: " + paths.join(", "), 1).outOfScope, bad);
  });
  it("accepts a body file and newline-delimited stdin", t => {
    const dir = mkdtempSync(join(tmpdir(), "guard-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "body");
    writeFileSync(path, "Allowed-Paths: docs/**");
    assert.deepEqual(cli([guard, "--check-scope", "--body-file", path],
      "docs/one.md\nsrc/foo\n", "Allowed-Paths: **", 1).outOfScope, ["src/foo"]);
  });
});

const now = "2026-01-01T12:00:00Z";
const ago = (minutes: number) => new Date(Date.parse(now) - minutes * 60_000).toISOString();
const gate = (conclusion = "success", minutes = 30) => ({
  id: 1, name: "CI Gate", conclusion, completed_at: ago(minutes), head_sha: "head",
});
const review = { state: "CHANGES_REQUESTED", commit_id: "head", submitted_at: ago(21) };
const pr = { number: 1, head: { sha: "head" }, checks: [gate()], body: "Owner-Agent: Lead\nRun-ID: 42" };
const classify = (extra: object) => classifyPullRequest({ ...pr, ...extra }, Date.parse(now));

describe("read-only factory watchdog", () => {
  it("batches all five queues deterministically with owner metadata, excluding drafts and closed PRs", t => {
    const pullRequests = [
      { ...pr, checks: [gate("failure", 16)] },
      { ...pr, number: 2, reviews: [review] },
      { ...pr, number: 3, labels: ["qa-approved"] },
      { ...pr, number: 4, labels: [{ name: "qa-approved" }, { name: "needs-human-review" }] },
      { ...pr, number: 5, reviews: [{ ...review, commit_id: "previous" }] },
      { ...pr, number: 6, draft: true }, { ...pr, number: 7, state: "closed" },
    ];
    const dir = mkdtempSync(join(tmpdir(), "watchdog-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "prs.json");
    writeFileSync(path, JSON.stringify({ pullRequests }));
    const report = cli([watchdog, "--input", path, "--json", "--now", now]);
    for (const [i, name] of ["ci_stuck", "changes_requested_idle", "safe_automerge_stalled",
      "human_merge_queue", "awaiting_qa"].entries()) {
      assert.deepEqual(report[name], [{ number: i + 1, headSha: "head", ownerAgent: "Lead", runId: "42" }]);
    }
    assert.equal(JSON.stringify(buildReport(pullRequests.reverse(), Date.parse(now))), JSON.stringify(report));
  });
  it("honors strict time limits, new commits, reruns and newer reviews", () => {
    assert.equal(classify({ checks: [gate("failure", 15)] }), null);
    assert.equal(classify({ checks: [gate("failure")], headCommittedAt: ago(5) }), null);
    assert.equal(classify({ checks: [{ ...gate("failure"), head_sha: "old" }] }), null);
    assert.equal(classify({ checks: [gate(), { ...gate(), status: "queued", id: 2 }] }), null);
    assert.equal(classify({ reviews: [{ ...review, submitted_at: ago(20) }] }), null);
    assert.equal(classify({ reviews: [review, { ...review, state: "APPROVED", submitted_at: ago(1) }] }), null);
    assert.equal(classify({ labels: ["qa-approved"], checks: [gate("success", 10)] }), null);
    assert.equal(classify({ labels: ["qa-approved", "do-not-merge"] }), null);
    const labeled = { labels: ["changes-requested"], changesRequestedAt: ago(21) };
    assert.equal(classify(labeled), "changes_requested_idle");
    assert.equal(classify({ ...labeled, headCommittedAt: ago(5), checks: [gate("success", 1)] }), "awaiting_qa");
  });
});
