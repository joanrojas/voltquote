import nodePath, { type PlatformPath } from "node:path";

/** The seed goes to `<repo>/data/sandbox`, whether run from the repo root or from the package. */
export function sandboxOutDir(cwd: string, path: PlatformPath = nodePath): string {
  const inPackage = /^(.*)[\\/]packages[\\/]sandbox(?:[\\/]|$)/.exec(path.resolve(cwd));
  return path.resolve(inPackage ? `${inPackage[1]}${path.sep}` : cwd, "data", "sandbox");
}
