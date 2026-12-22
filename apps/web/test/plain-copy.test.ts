import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { plainSpanish, requestTitle } from "../src/lib/plain-copy";

const ROOT = resolve(import.meta.dirname, "../../..");

/** Words a counter rep should never read. Matching is per whole word and ignores case. */
const BANNED =
  /(?<![\p{L}\p{N}_/-])(RFQs?|BOMs?|UoMs?|MPN|SLA|snapshots?|tenants?|workspaces?|sandbox|golden|stock|match|busbar|override|viewer|JSON|payload|motor de precios)(?![\p{L}\p{N}_/-])/iu;

/** Messages only a webhook provider or an administrator receives. */
const PROVIDER_ONLY = new Set(
  [
    "channel-routes",
    "email-intake",
    "email-parser",
    "idempotency",
    "ingress",
    "resend-client",
    "verify",
    "whatsapp-config",
    "whatsapp-parser",
  ].map((name) => `src/lib/inbound/${name}.ts`),
);

/** Exact strings that contain a banned word and are not daily copy. */
const ALLOWED: Record<string, string[]> = {
  // Shown only to the simulated local viewer, which is demo mode.
  "src/lib/viewer-identity.ts": ["Local Dev (sandbox)"],
  // Old stored titles, translated before they are shown.
  "src/lib/plain-copy.ts": ["RFQ web", "RFQ email", "RFQ WhatsApp"],
  // Server configuration error, read by an administrator.
  "src/lib/distributor-profile.ts": ["no es JSON válido"],
  // Second tenant of the isolation tests.
  "src/lib/sandbox-data.ts": ["Otro Tenant Aislado"],
  // Internal lock reason. No screen or response shows it.
  "src/lib/pricing-bridge.ts": ["Margen por debajo del piso — requiere override de supervisor"],
};

/** JSX attributes that hold code, not copy. */
const CODE_ATTRIBUTES = new Set(["className", "data-testid", "data-variant", "href", "id", "key", "name", "type", "src"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(resolve(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

function literalText(node: ts.Node): string | null {
  if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("…");
  }
  return null;
}

/** Identifiers, enum values, routes and SQL are code. Prose has a space or starts like a label. */
function isCopy(node: ts.Node, text: string): boolean {
  if (ts.isJsxText(node)) return text.trim() !== "";
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent)) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isJsxAttribute(parent)) return !CODE_ATTRIBUTES.has(parent.name.getText());
  if (/\/api\/|^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|SET|LOCK)\s/i.test(text)) return false;
  return /\s/.test(text.trim()) || /^\p{Lu}\p{Ll}/u.test(text) || /^(RFQs?|BOMs?|UoMs?|MPN|SLA)$/.test(text);
}

function insideCodeAttribute(node: ts.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isJsxAttribute(current)) return CODE_ATTRIBUTES.has(current.name.getText());
    if (ts.isJsxElement(current) || ts.isFunctionLike(current)) return false;
  }
  return false;
}

export function bannedCopy(file: string, content: string): string[] {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const text = literalText(node);
    if (text !== null && isCopy(node, text) && !insideCodeAttribute(node) && BANNED.test(text)) {
      if (!ALLOWED[file]?.includes(text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${file}:${line + 1} ${text.trim()}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("plain Spanish in visible copy", () => {
  it("has no banned word in screens, API messages or shared copy", () => {
    const files = [...sourceFiles("app"), ...sourceFiles("src")]
      .map((file) => relative(ROOT, resolve(ROOT, file)).split(sep).join("/"))
      .filter((file) => !PROVIDER_ONLY.has(file));
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((file) => bannedCopy(file, readFileSync(resolve(ROOT, file), "utf8")))).toEqual([]);
  });

  it("catches copy and ignores identifiers", () => {
    const sample = `
      import { x } from "@/lib/rfq workspace";
      const url = \`/api/rfqs/\${id}/workspace\`;
      const status = { rfq_id: "rfq", code: "UOM_ERROR", kind: "WORKSPACE" };
      throw new ApiError(409, "STALE", "El snapshot cambió");
      const label = { label: "Stock" };
      const view = (
        <p className="bom workspace" data-testid="golden rfq" aria-label="UoM línea 1" title={"Sin " + "SLA"}>
          Bandeja de RFQs {\`Nuevo BOM \${id}\`}
        </p>
      );`;
    expect(bannedCopy("sample.tsx", sample).map((entry) => entry.replace(/^\S+ /, ""))).toEqual([
      "El snapshot cambió",
      "Stock",
      "UoM línea 1",
      "SLA",
      "Bandeja de RFQs",
      "Nuevo BOM …",
    ]);
  });

  it("rewords text that comes from pricing, matching and old stored titles", () => {
    for (const text of ["UoM faltante", "UoM incompatible", "MPN exacto QO120"]) {
      expect(plainSpanish(text)).not.toMatch(BANNED);
    }
    expect(plainSpanish("QO NO es drop-in en QP")).toBe("QO NO es intercambiable directo en QP");
    for (const title of ["RFQ web", "RFQ email", "RFQ WhatsApp", "BOM Excel planta", "CSV BOM tabuladores", "Foto BOM obra"]) {
      expect(requestTitle(title)).not.toMatch(BANNED);
    }
    expect(requestTitle("Asunto del comprador")).toBe("Asunto del comprador");
  });
});
