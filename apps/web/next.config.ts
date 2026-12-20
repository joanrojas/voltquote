import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@voltquote/schema",
    "@voltquote/pricing",
    "@voltquote/sandbox",
    "@voltquote/ai-matching",
  ],
  serverExternalPackages: ["@react-pdf/renderer", "exceljs"],
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
