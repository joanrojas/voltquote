import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

const nextConfig: NextConfig = {
  outputFileTracingRoot: repoRoot,
  poweredByHeader: false,
  transpilePackages: [
    "@voltquote/schema",
    "@voltquote/pricing",
    "@voltquote/sandbox",
    "@voltquote/ai-matching",
  ],
  // pdfkit 0.21 loads AFM metrics with createRequire("./standard-fonts/*.cjs").
  // Next.js NFT does not follow those dynamic requires, so Vercel functions
  // ship pdfkit.node.mjs without Helvetica.cjs and PDF export crashes.
  serverExternalPackages: [
    "@react-pdf/renderer",
    "@react-pdf/font",
    "pdfkit",
    "exceljs",
    "pg",
    "@voltquote/erp-connectors",
  ],
  outputFileTracingIncludes: {
    "/api/rfqs/[id]/export/pdf": [
      "./node_modules/pdfkit/js/standard-fonts/**/*",
      "./node_modules/pdfkit/js/data/**/*",
      "../../node_modules/pdfkit/js/standard-fonts/**/*",
      "../../node_modules/pdfkit/js/data/**/*",
    ],
    "/api/rfqs/**": [
      "./node_modules/pdfkit/js/standard-fonts/**/*",
      "./node_modules/pdfkit/js/data/**/*",
      "../../node_modules/pdfkit/js/standard-fonts/**/*",
      "../../node_modules/pdfkit/js/data/**/*",
    ],
  },
  eslint: { ignoreDuringBuilds: true },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
