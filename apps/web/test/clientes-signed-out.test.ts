import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CustomersPage from "../../../app/clientes/page";
import CustomerDetailPage from "../../../app/clientes/[id]/page";
import PerdidasPage from "../../../app/perdidas/page";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    set: () => undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  useParams: () => ({ id: "cust-CLI-0482" }),
}));

const ORIGINAL_ENV = {
  VERCEL: process.env.VERCEL,
  CURSOR_APP_ID: process.env.CURSOR_APP_ID,
};

describe("signed-out /clientes SSR", () => {
  beforeEach(() => {
    process.env.VERCEL = "1";
    delete process.env.CURSOR_APP_ID;
  });

  afterEach(() => {
    if (ORIGINAL_ENV.VERCEL === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = ORIGINAL_ENV.VERCEL;
    if (ORIGINAL_ENV.CURSOR_APP_ID === undefined) delete process.env.CURSOR_APP_ID;
    else process.env.CURSOR_APP_ID = ORIGINAL_ENV.CURSOR_APP_ID;
  });

  it("renders a signed-out /clientes state instead of the empty Nuevo comprador form", async () => {
    const markup = renderToStaticMarkup(await CustomersPage());
    expect(markup).toContain("Inicia sesión");
    expect(markup).toContain("Entrar a la demo");
    expect(markup).toContain("clientes-signed-out");
    expect(markup).not.toContain("Nuevo comprador");
    expect(markup).not.toMatch(/UNAUTHENTICATED|401/);
  });

  it("renders a signed-out customer detail state without HTTP 401", async () => {
    const markup = renderToStaticMarkup(await CustomerDetailPage());
    expect(markup).toContain("Inicia sesión");
    expect(markup).not.toMatch(/UNAUTHENTICATED|401/);
  });

  it("keeps /perdidas signed-out rendering aligned with /clientes", async () => {
    const markup = renderToStaticMarkup(await PerdidasPage());
    expect(markup).toContain("Inicia sesión");
    expect(markup).not.toMatch(/UNAUTHENTICATED/);
  });
});
