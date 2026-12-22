import { afterEach, describe, expect, it, vi } from "vitest";
import { formatQuoteFolio, mexicoCityYear, nextFolio, sslConfigForUrl } from "../src/lib/store";
import { resetAll } from "./helpers";

describe("dynamic quote folio year and Postgres TLS", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetAll();
  });

  it("rolls COT-YYYY folios on 1 January in America/Mexico_City", () => {
    resetAll();
    expect(mexicoCityYear(new Date("2026-12-31T23:30:00-06:00"))).toBe("2026");
    expect(formatQuoteFolio(7, new Date("2026-12-31T23:30:00-06:00"))).toBe("COT-2026-0007");
    expect(mexicoCityYear(new Date("2027-01-01T00:00:00-06:00"))).toBe("2027");
    expect(formatQuoteFolio(1, new Date("2027-01-01T00:00:00-06:00"))).toBe("COT-2027-0001");

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T06:00:00.000Z"));
    expect(nextFolio()).toBe("COT-2027-0001");
  });

  it("verifies Postgres TLS certificates for hosted production connections", () => {
    expect(sslConfigForUrl("postgresql://voltquote@localhost:5432/voltquote")).toBeUndefined();
    expect(
      sslConfigForUrl("postgresql://app:secret@ep-demo.neon.tech/voltquote?sslmode=require"),
    ).toEqual({ rejectUnauthorized: true });
    expect(
      sslConfigForUrl("postgresql://app:secret@db.supabase.co:5432/postgres?sslmode=require"),
    ).toEqual({ rejectUnauthorized: true, ca: expect.stringContaining("BEGIN CERTIFICATE") });
    expect(
      sslConfigForUrl("postgresql://app:secret@voltquote.postgres.database.azure.com/voltquote?sslmode=verify-full"),
    ).toEqual({ rejectUnauthorized: true });
  });
});
