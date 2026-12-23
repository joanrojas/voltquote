import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DataDeletionPage from "../../app/data-deletion/page";
import PrivacyPage from "../../app/privacy/page";

describe("public privacy pages", () => {
  it("renders the Spanish privacy notice without requiring a session", () => {
    const markup = renderToStaticMarkup(createElement(PrivacyPage));
    expect(markup).toContain('data-testid="privacy-page"');
    expect(markup).toContain("Aviso de privacidad");
    expect(markup).toContain("WhatsApp");
    expect(markup).toContain("Cliente sin asignar");
    expect(markup).toContain('href="/data-deletion"');
    expect(markup).toContain("Privacy notice (English)");
    expect(markup).not.toMatch(/UNAUTHENTICATED|401/);
  });

  it("renders data-deletion instructions that point back to the privacy notice", () => {
    const markup = renderToStaticMarkup(createElement(DataDeletionPage));
    expect(markup).toContain('data-testid="data-deletion-page"');
    expect(markup).toContain("Eliminación de datos personales");
    expect(markup).toContain("distribuidora que recibió");
    expect(markup).toContain('href="/privacy"');
    expect(markup).toContain("Data deletion (English)");
    expect(markup).not.toMatch(/UNAUTHENTICATED|401/);
  });
});
