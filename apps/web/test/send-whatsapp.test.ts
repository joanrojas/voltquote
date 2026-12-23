import { describe, expect, it } from "vitest";
import { whatsappChatLink } from "../src/lib/phone";

describe("whatsappChatLink", () => {
  it("opens the same Mexican chat for every way of writing the number", () => {
    for (const raw of ["81 1234 5678", "(81) 1234-5678", "528112345678", "+52 81 1234 5678", "+52 1 81 1234 5678"]) {
      expect(whatsappChatLink(raw, "Hola")).toBe("https://wa.me/528112345678?text=Hola");
    }
    expect(whatsappChatLink("+1 (512) 555-0100", "Hola")).toBe("https://wa.me/15125550100?text=Hola");
  });

  it("gives no link without a valid number", () => {
    for (const raw of [null, undefined, "", "1234", "garza@ejemplo.mx"]) {
      expect(whatsappChatLink(raw, "Hola")).toBeNull();
    }
  });

  it("keeps accents, line breaks, ampersands and percent signs of the message", () => {
    const text = "Hola, Eléctrica Peña & Hijos:\n\n1. Cable 12 · IVA (16%): $1,160.00 #1";
    const link = new URL(whatsappChatLink("8112345678", text)!);
    expect(link.searchParams.get("text")).toBe(text);
    expect([...link.searchParams.keys()]).toEqual(["text"]);
    expect(link.hash).toBe("");
  });
});
