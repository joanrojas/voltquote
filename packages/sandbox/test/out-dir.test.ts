import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { sandboxOutDir } from "../src/out-dir.js";

// The other platform's `resolve` reads the host cwd only for relative input, so absolute paths work on any OS.
describe("sandboxOutDir", () => {
  it("writes to the repo data/sandbox on Windows from the package or the root", () => {
    const expected = "C:\\work\\voltquote\\data\\sandbox";
    expect(sandboxOutDir("C:\\work\\voltquote\\packages\\sandbox", win32)).toBe(expected);
    expect(sandboxOutDir("C:\\work\\voltquote", win32)).toBe(expected);
  });

  it("writes to the repo data/sandbox on POSIX from the package or the root", () => {
    expect(sandboxOutDir("/work/voltquote/packages/sandbox", posix)).toBe("/work/voltquote/data/sandbox");
    expect(sandboxOutDir("/work/voltquote", posix)).toBe("/work/voltquote/data/sandbox");
    expect(sandboxOutDir("/work/packages/sandbox-tools", posix)).toBe("/work/packages/sandbox-tools/data/sandbox");
  });
});
