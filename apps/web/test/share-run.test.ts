import { describe, expect, it } from "vitest";
import { createRunSharer } from "../src/lib/share-run";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("shared runs", () => {
  it("never joins a run that read before the caller asked", async () => {
    const share = createRunSharer<number>();
    const gate = deferred();
    let saved = 1;
    let runs = 0;
    const read = async () => {
      runs += 1;
      const seen = saved;
      await gate.promise;
      return seen;
    };
    const first = share("tenant", read);
    saved = 2;
    const late = [share("tenant", read), share("tenant", read), share("tenant", read)];
    gate.resolve();
    expect(await first).toBe(1);
    expect(await Promise.all(late)).toEqual([2, 2, 2]);
    expect(runs).toBe(2);
    saved = 3;
    expect(await share("tenant", read)).toBe(3);
  });

  it("runs one at a time per key and keeps keys independent", async () => {
    const share = createRunSharer<void>();
    const gate = deferred();
    const active = { a: 0, b: 0 };
    let peakA = 0;
    const run = (key: "a" | "b") => async () => {
      active[key] += 1;
      peakA = Math.max(peakA, active.a);
      await gate.promise;
      active[key] -= 1;
    };
    const all = [share("a", run("a")), share("a", run("a")), share("a", run("a")), share("b", run("b"))];
    expect(active).toEqual({ a: 1, b: 1 });
    gate.resolve();
    await Promise.all(all);
    expect(peakA).toBe(1);
  });

  it("reports a failure to its callers and recovers on the next run", async () => {
    const share = createRunSharer<string>();
    const failed = share("tenant", async () => {
      throw new Error("caída");
    });
    const next = share("tenant", async () => "ok");
    await expect(failed).rejects.toThrow("caída");
    expect(await next).toBe("ok");
    expect(await share("tenant", async () => "otra vez")).toBe("otra vez");
  });
});
