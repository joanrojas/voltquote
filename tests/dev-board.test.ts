import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  buildDevBoardReport,
  checkPreflight,
  computeFileOverlaps,
  detectBacklogClaims,
  rankUnblockedBacklog,
} from "../scripts/dev-board.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(repoRoot, "scripts", "dev-board.mjs");
const fixtureDirs: string[] = [];

after(() => {
  for (const dir of fixtureDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sampleBacklog() {
  return {
    gates: [
      { id: "PILOT-DISTRIBUTOR", status: "pending" },
      { id: "INTERNAL-READY", status: "confirmed" },
    ],
    tasks: [
      {
        id: "W1-WEB",
        title: "Foundation web",
        phase: "W1",
        track: "web",
        effort: "M",
        depends_on: [],
        gates: [],
        status: "done",
      },
      {
        id: "W2-WON",
        title: "WON export",
        phase: "W2",
        track: "connectors",
        effort: "L",
        depends_on: ["W1-WEB"],
        gates: [],
        status: "done",
      },
      {
        id: "W2-E2E",
        title: "E2E quoting",
        phase: "W2",
        track: "web",
        effort: "M",
        depends_on: ["W1-WEB"],
        gates: [],
        status: "done",
      },
      {
        id: "W2-UX",
        title: "Exception-only UX",
        phase: "W2",
        track: "web",
        effort: "M",
        depends_on: ["W2-E2E", "W2-WON"],
        gates: [],
        status: "todo",
      },
      {
        id: "W2-SIGNOFF",
        title: "Fresh-Eyes sign-off",
        phase: "W2",
        track: "web",
        effort: "M",
        depends_on: ["W2-UX"],
        gates: [],
        status: "todo",
      },
      {
        id: "P1-TENANT",
        title: "Pilot tenant",
        phase: "P1",
        track: "schema",
        effort: "M",
        depends_on: ["W2-SIGNOFF"],
        gates: ["PILOT-DISTRIBUTOR"],
        status: "todo",
      },
      {
        id: "EM-02",
        title: "Inbound email parser",
        phase: "W2",
        track: "web",
        effort: "M",
        depends_on: ["W1-WEB"],
        gates: [],
        status: "todo",
      },
      {
        id: "WA-02",
        title: "WhatsApp demo inbox",
        phase: "W2",
        track: "web",
        effort: "M",
        depends_on: ["W1-WEB"],
        gates: ["INTERNAL-READY"],
        status: "todo",
      },
    ],
  };
}

function writeFixture(payload: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "voltquote-dev-board-"));
  fixtureDirs.push(dir);
  const path = join(dir, "fixture.json");
  writeFileSync(path, JSON.stringify(payload, null, 2));
  return path;
}

function runCli(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", cli, ...args],
    {
      encoding: "utf8",
      env: { ...process.env, ...env },
    },
  );
}

describe("computeFileOverlaps", () => {
  it("returns an empty list when open PRs touch disjoint files", () => {
    const overlaps = computeFileOverlaps([
      { number: 12, files: ["src/lib/store.ts", "app/perdidas/page.tsx"] },
      { number: 13, files: ["roadmap/BACKLOG.json"] },
    ]);
    assert.deepEqual(overlaps, []);
  });

  it("reports an exact path claimed by two open PRs", () => {
    const overlaps = computeFileOverlaps([
      { number: 12, files: ["src/lib/store.ts", "src/lib/money.ts"] },
      { number: 15, files: ["src/lib/store.ts", "app/page.tsx"] },
    ]);
    assert.deepEqual(overlaps, [
      { path: "src/lib/store.ts", pullRequests: [12, 15] },
    ]);
  });

  it("groups a path touched by three or more open PRs", () => {
    const overlaps = computeFileOverlaps([
      { number: 14, files: [{ path: "src/lib/quote-service.ts" }] },
      { number: 15, files: ["src/lib/quote-service.ts", "src/lib/store.ts"] },
      { number: 16, files: ["src/lib/quote-service.ts"] },
      { number: 12, files: ["src/lib/store.ts"] },
    ]);
    assert.deepEqual(overlaps, [
      { path: "src/lib/quote-service.ts", pullRequests: [14, 15, 16] },
      { path: "src/lib/store.ts", pullRequests: [12, 15] },
    ]);
  });
});

describe("detectBacklogClaims", () => {
  it("extracts W2-UX, EM-02, and WA-02 from title, body, and branch", () => {
    assert.deepEqual(
      detectBacklogClaims({
        title: "Ship W2-UX exception-only review",
        body: "Also unblocks EM-02 after the inbox lands.",
        branch: "cursor/wa-02-demo-inbox-245f",
      }),
      ["EM-02", "W2-UX", "WA-02"],
    );
  });

  it("does not treat NOM-001-SEDE or PR numbers as backlog claims", () => {
    const claimed = detectBacklogClaims({
      title: "Never guarantee NOM-001-SEDE on substitutes",
      body: "See PR-12 and UTF-8 catalog codes.",
      branch: "cursor/safety-copy-245f",
    });
    assert.deepEqual(claimed, []);
  });

  it("maps each open PR to the IDs it claims", () => {
    const claims = detectBacklogClaims(
      [
        {
          number: 15,
          title: "Multi-buyer workspace",
          body: "Implements W2-UX.",
          headRefName: "cursor/multi-buyer-rfq-workspace-0f54",
        },
        {
          number: 16,
          title: "Signed inbound webhooks",
          body: "Claims WA-02 for the Cloud API demo path.",
          headRefName: "cursor/signed-inbound-email-whatsapp-86e4",
        },
      ],
      { knownIds: sampleBacklog().tasks.map((task) => task.id) },
    );
    assert.deepEqual(claims, [
      { number: 15, claimedIds: ["W2-UX"] },
      { number: 16, claimedIds: ["WA-02"] },
    ]);
  });
});

describe("rankUnblockedBacklog", () => {
  it("returns todo tasks whose depends_on are done and whose gates are confirmed", () => {
    const ranked = rankUnblockedBacklog(sampleBacklog());
    assert.deepEqual(
      ranked.map((task) => task.id),
      ["W2-UX", "EM-02", "WA-02"],
    );
    assert.equal(ranked[0]?.rank, 1);
  });

  it("excludes tasks whose dependencies are not done", () => {
    const ranked = rankUnblockedBacklog(sampleBacklog());
    assert.equal(
      ranked.some((task) => task.id === "W2-SIGNOFF"),
      false,
    );
  });

  it("excludes tasks claimed by an open PR", () => {
    const ranked = rankUnblockedBacklog(sampleBacklog(), ["W2-UX", "EM-02"]);
    assert.deepEqual(
      ranked.map((task) => task.id),
      ["WA-02"],
    );
  });

  it("excludes tasks waiting on unprovided human-asset gates", () => {
    const backlog = sampleBacklog();
    backlog.tasks.push({
      id: "P1-CATALOG",
      title: "Import real catalog",
      phase: "P1",
      track: "connectors",
      effort: "L",
      depends_on: ["W1-WEB"],
      gates: ["PILOT-DISTRIBUTOR"],
      status: "todo",
    });
    const ranked = rankUnblockedBacklog(backlog);
    assert.equal(
      ranked.some((task) => task.id === "P1-CATALOG" || task.id === "P1-TENANT"),
      false,
    );
  });
});

describe("pre-flight claim check", () => {
  it("fails when two agents try to claim W2-UX", () => {
    const result = checkPreflight({
      taskId: "W2-UX",
      files: ["src/components/ExceptionReview.tsx"],
      backlog: sampleBacklog(),
      pullRequests: [
        {
          number: 15,
          title: "Exception-only review",
          body: "This PR claims W2-UX.",
          headRefName: "cursor/w2-ux-exception-only-0f54",
          files: ["app/rfqs/[id]/page.tsx"],
        },
      ],
    });
    assert.equal(result.ok, false);
    assert.equal(result.conflicts[0]?.type, "task");
    assert.equal(result.conflicts[0]?.taskId, "W2-UX");
    assert.match(result.conflicts[0]?.message || "", /already claimed by open PR #15/);
  });

  it("fails when --check-files collides with an open PR", () => {
    const result = checkPreflight({
      files: ["src/lib/store.ts", "scripts/dev-board.mjs"],
      pullRequests: [
        {
          number: 12,
          title: "Lost-sale tracking",
          body: "",
          headRefName: "cursor/lost-sale-tracking-f64f",
          files: ["src/lib/store.ts"],
        },
      ],
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.conflicts[0]?.files, ["src/lib/store.ts"]);
  });

  it("passes when the task and files are unclaimed", () => {
    const result = checkPreflight({
      taskId: "EM-02",
      files: ["scripts/dev-board.mjs"],
      backlog: sampleBacklog(),
      pullRequests: [
        {
          number: 15,
          title: "W2-UX workspace",
          body: "",
          headRefName: "cursor/w2-ux-0f54",
          files: ["app/page.tsx"],
        },
      ],
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.conflicts, []);
  });
});

describe("buildDevBoardReport", () => {
  it("summarizes draft state, CI Gate, QA labels, claims, and unblocked work", () => {
    const report = buildDevBoardReport({
      backlog: sampleBacklog(),
      pullRequests: [
        {
          number: 12,
          title: "Lost-sale tracking",
          body: "No backlog id here.",
          isDraft: false,
          headRefName: "cursor/lost-sale-tracking-f64f",
          labels: [{ name: "needs-human-review" }, { name: "changes-requested" }],
          files: [{ path: "src/lib/store.ts" }],
          statusCheckRollup: [{ name: "CI Gate", conclusion: "SUCCESS" }],
        },
        {
          number: 15,
          title: "W2-UX exception-only review",
          body: "",
          isDraft: true,
          headRefName: "cursor/w2-ux-0f54",
          labels: [],
          files: ["src/lib/store.ts", "app/page.tsx"],
          statusCheckRollup: [{ name: "CI Gate", conclusion: "FAILURE" }],
        },
      ],
    });

    assert.equal(report.openCount, 2);
    assert.equal(report.openPullRequests[0]?.status, "ready");
    assert.equal(report.openPullRequests[0]?.ciGate, "success");
    assert.deepEqual(report.openPullRequests[0]?.qaLabels, [
      "changes-requested",
      "needs-human-review",
    ]);
    assert.deepEqual(report.openPullRequests[1]?.claimedIds, ["W2-UX"]);
    assert.equal(report.openPullRequests[1]?.draft, true);
    assert.deepEqual(report.fileOverlaps, [
      { path: "src/lib/store.ts", pullRequests: [12, 15] },
    ]);
    assert.deepEqual(
      report.unblockedBacklog.map((task) => task.id),
      ["EM-02", "WA-02"],
    );
  });
});

describe("CLI", () => {
  it("prints help and exits 0", () => {
    const result = runCli(["--help"]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /--check-task/);
    assert.match(result.stdout, /--input/);
  });

  it("runs offline from a fixture and fails pre-flight on a duplicate W2-UX claim", () => {
    const fixture = writeFixture({
      backlog: sampleBacklog(),
      pullRequests: [
        {
          number: 15,
          title: "Claim W2-UX",
          body: "Implements W2-UX.",
          isDraft: true,
          headRefName: "cursor/w2-ux-0f54",
          labels: [],
          files: ["app/rfqs/[id]/page.tsx"],
          statusCheckRollup: [{ name: "CI Gate", conclusion: "SUCCESS" }],
        },
      ],
    });

    const clear = runCli(["--json", "--input", fixture, "--check-task", "EM-02"]);
    assert.equal(clear.status, 0, clear.stderr);
    const clearReport = JSON.parse(clear.stdout);
    assert.equal(clearReport.preflight.ok, true);

    const conflict = runCli([
      "--json",
      "--input",
      fixture,
      "--check-task",
      "W2-UX",
      "--check-files",
      "app/rfqs/[id]/page.tsx",
    ]);
    assert.equal(conflict.status, 1);
    const conflictReport = JSON.parse(conflict.stdout);
    assert.equal(conflictReport.preflight.ok, false);
    assert.equal(conflictReport.preflight.conflicts.length >= 1, true);
  });

  it("exits 1 with --fail-on-overlap when two fixture PRs share a file", () => {
    const fixture = writeFixture({
      backlog: sampleBacklog(),
      pullRequests: [
        {
          number: 12,
          title: "A",
          body: "",
          headRefName: "cursor/a",
          files: ["src/lib/store.ts"],
        },
        {
          number: 15,
          title: "B",
          body: "",
          headRefName: "cursor/b",
          files: ["src/lib/store.ts"],
        },
      ],
    });
    const result = runCli(["--input", fixture, "--fail-on-overlap"]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /src\/lib\/store.ts/);
  });
});
