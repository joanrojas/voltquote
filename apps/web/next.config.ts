import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

const nextConfig: NextConfig = {
  outputFileTracingRoot: repoRoot,
  transpilePackages: [
    "@voltquote/schema",
    "@voltquote/pricing",
    "@voltquote/sandbox",
    "@voltquote/ai-matching",
  ],
  serverExternalPackages: ["@react-pdf/renderer", "exceljs", "pg", "@voltquote/erp-connectors"],
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
