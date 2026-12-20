import type { BrandEquivalent, EquivalenceType } from "@voltquote/schema";
import { isCanonicalCatalogSku, type CatalogSku } from "./catalog.js";

function canonSku(skus: CatalogSku[]): CatalogSku[] {
  return skus.filter((s) => isCanonicalCatalogSku(s));
}

interface PairDraft {
  a: CatalogSku;
  b: CatalogSku;
  equivalence_type: EquivalenceType;
  compatibility_notes: string;
  mount_compatible: boolean;
}

export function generateBrandEquivalents(skus: CatalogSku[]): BrandEquivalent[] {
  const catalog = canonSku(skus);
  const pairs: PairDraft[] = [];
  const seen = new Set<string>();

  const addPair = (left: CatalogSku, right: CatalogSku, draft: Omit<PairDraft, "a" | "b">) => {
    if (left.erp_sku_id === right.erp_sku_id) return;
    const key = unorderedPairKey(left.manufacturer_part_number, right.manufacturer_part_number);
    if (seen.has(key)) return;
    seen.add(key);
    const [a, b] = left.manufacturer_part_number <= right.manufacturer_part_number ? [left, right] : [right, left];
    pairs.push({ a, b, ...draft });
  };

  const breakers = catalog.filter(
    (s) => s.category === "breaker" && !["POWERPACT", "3VA", "TMAX"].includes(s.structured_specs.series ?? ""),
  );
  for (const source of breakers) {
    const peers = breakers.filter(
      (t) =>
        t.erp_sku_id !== source.erp_sku_id &&
        t.structured_specs.poles === source.structured_specs.poles &&
        t.structured_specs.amps === source.structured_specs.amps,
    );
    for (const target of peers) {
      const sameBus =
        source.structured_specs.busbar_family === target.structured_specs.busbar_family &&
        source.structured_specs.mount === target.structured_specs.mount;
      addPair(source, target, {
        equivalence_type: sameBus ? "DROP_IN" : "FUNCTIONAL_CHECK_MOUNT",
        compatibility_notes: sameBus
          ? "Misma familia de montaje"
          : `${source.structured_specs.series} (${source.structured_specs.busbar_family}) NO es intercambiable físicamente con ${target.structured_specs.series} (${target.structured_specs.busbar_family})`,
        mount_compatible: sameBus,
      });
    }
  }

  const cables = catalog.filter(
    (s) => s.category === "cable" && (s.structured_specs.insulation ?? "").includes("THW"),
  );
  for (const source of cables) {
    const peers = cables.filter(
      (t) =>
        t.canonical_brand !== source.canonical_brand &&
        t.structured_specs.gauge_awg === source.structured_specs.gauge_awg &&
        t.structured_specs.color === source.structured_specs.color &&
        t.selling_uom === source.selling_uom,
    );
    for (const target of peers) {
      addPair(source, target, {
        equivalence_type: "CABLE_NORM_PARITY",
        compatibility_notes: "Paridad NOM-063-SCFI 90°C 600V LS — confirmar aislamiento exacto THW-LS vs THW-2-LS",
        mount_compatible: true,
      });
    }
  }

  const devices = catalog.filter((s) => s.category === "wiring_device");
  for (const source of devices) {
    const peers = devices.filter(
      (t) =>
        t.canonical_brand !== source.canonical_brand &&
        t.structured_specs.series === source.structured_specs.series &&
        t.structured_specs.color === source.structured_specs.color,
    );
    for (const target of peers) {
      addPair(source, target, {
        equivalence_type: "DROP_IN",
        compatibility_notes: "Dispositivo de cableado equivalente de especificación comercial",
        mount_compatible: true,
      });
    }
  }

  const contactors = catalog.filter((s) => s.category === "contactor");
  for (const source of contactors) {
    const peers = contactors.filter(
      (t) =>
        t.canonical_brand !== source.canonical_brand &&
        t.structured_specs.amps === source.structured_specs.amps &&
        t.structured_specs.coil_voltage_v === source.structured_specs.coil_voltage_v,
    );
    for (const target of peers) {
      addPair(source, target, {
        equivalence_type: "DROP_IN",
        compatibility_notes:
          "Contactor DIN-rail AC-3 con misma corriente y tensión de bobina — confirmar auxiliares y coordinación",
        mount_compatible: true,
      });
    }
  }

  const fuses = catalog.filter((s) => s.category === "fuse");
  const fusePeerClass: Record<string, string[]> = {
    "FRS-R": ["TRS-R"],
    "TRS-R": ["FRS-R"],
    "LPN-RK": ["A6D"],
    A6D: ["LPN-RK"],
  };
  for (const source of fuses) {
    const allowed = fusePeerClass[source.structured_specs.fuse_class ?? ""] ?? [];
    const peers = fuses.filter(
      (t) =>
        t.canonical_brand !== source.canonical_brand &&
        allowed.includes(t.structured_specs.fuse_class ?? "") &&
        t.structured_specs.amps === source.structured_specs.amps &&
        t.structured_specs.voltage_v === source.structured_specs.voltage_v,
    );
    for (const target of peers) {
      addPair(source, target, {
        equivalence_type: "DROP_IN",
        compatibility_notes: "Fusible de misma clase, tensión y amperaje — confirmar curva y portafusible",
        mount_compatible: true,
      });
    }
  }

  const mccbs = catalog.filter(
    (s) => s.category === "breaker" && ["POWERPACT", "3VA", "TMAX"].includes(s.structured_specs.series ?? ""),
  );
  for (const source of mccbs) {
    const peers = mccbs.filter(
      (t) =>
        t.canonical_brand !== source.canonical_brand &&
        t.structured_specs.poles === source.structured_specs.poles &&
        t.structured_specs.amps === source.structured_specs.amps,
    );
    for (const target of peers) {
      addPair(source, target, {
        equivalence_type: "FUNCTIONAL_CHECK_MOUNT",
        compatibility_notes: `${source.structured_specs.series} NO es drop-in en tablero ${target.structured_specs.series} — verificar bus y zapatas`,
        mount_compatible: false,
      });
    }
  }

  const byType = (type: EquivalenceType | "MCCB" | "BREAKER" | "CONTACTOR" | "FUSE") => {
    if (type === "MCCB") {
      return pairs.filter((p) => ["POWERPACT", "3VA", "TMAX"].includes(p.a.structured_specs.series ?? ""));
    }
    if (type === "BREAKER") {
      return pairs.filter(
        (p) =>
          p.a.category === "breaker" &&
          !["POWERPACT", "3VA", "TMAX"].includes(p.a.structured_specs.series ?? ""),
      );
    }
    if (type === "CONTACTOR") return pairs.filter((p) => p.a.category === "contactor");
    if (type === "FUSE") return pairs.filter((p) => p.a.category === "fuse");
    return pairs.filter((p) => p.equivalence_type === type);
  };

  const selectedPairs: PairDraft[] = [];
  const takePairs = (list: PairDraft[], maxPairs: number) => {
    let taken = 0;
    for (const pair of list) {
      if (selectedPairs.length >= 275 || taken >= maxPairs) break;
      if (selectedPairs.includes(pair)) continue;
      selectedPairs.push(pair);
      taken += 1;
    }
  };

  takePairs(byType("BREAKER"), 70);
  takePairs(byType("CABLE_NORM_PARITY"), 80);
  takePairs(byType("DROP_IN").filter((p) => p.a.category === "wiring_device"), 30);
  takePairs(byType("CONTACTOR"), 40);
  takePairs(byType("FUSE"), 25);
  takePairs(byType("MCCB"), 18);

  if (selectedPairs.length < 200) {
    for (const pair of pairs) {
      if (selectedPairs.length >= 200) break;
      if (!selectedPairs.includes(pair)) selectedPairs.push(pair);
    }
  }

  const rows: BrandEquivalent[] = [];
  for (const pair of selectedPairs) {
    rows.push(toRow(pair.a, pair.b, pair));
    rows.push(toRow(pair.b, pair.a, pair));
  }

  const unique = dedupe(rows);
  return unique.slice(0, 550).map((row, i) => ({ ...row, id: `EQ-${String(i + 1).padStart(4, "0")}` }));
}

function toRow(source: CatalogSku, target: CatalogSku, pair: PairDraft): BrandEquivalent {
  return {
    id: "",
    distributor_id: null,
    source_brand: source.canonical_brand,
    source_mpn: source.manufacturer_part_number,
    target_brand: target.canonical_brand,
    target_mpn: target.manufacturer_part_number,
    equivalence_type: pair.equivalence_type,
    compatibility_notes: pair.compatibility_notes,
    is_verified: true,
    mount_compatible: pair.mount_compatible,
    source_mount: source.structured_specs.mount,
    target_mount: target.structured_specs.mount,
    source_busbar_family: source.structured_specs.busbar_family,
    target_busbar_family: target.structured_specs.busbar_family,
  };
}

function unorderedPairKey(a: string, b: string): string {
  return [a, b].sort().join("||");
}

function dedupe(rows: BrandEquivalent[]): BrandEquivalent[] {
  const seen = new Set<string>();
  const out: BrandEquivalent[] = [];
  for (const row of rows) {
    const key = `${row.source_mpn}|${row.target_mpn}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

export function mountsAreCompatible(source: CatalogSku, target: CatalogSku): boolean {
  if (source.category !== "breaker" || target.category !== "breaker") return true;
  const a = source.structured_specs.busbar_family;
  const b = target.structured_specs.busbar_family;
  if (!a || !b) return false;
  return a === b;
}

export function assertEquivalentSymmetry(rows: BrandEquivalent[]): string[] {
  const failures: string[] = [];
  const byKey = new Map(rows.map((r) => [`${r.source_mpn}|${r.target_mpn}`, r]));
  for (const row of rows) {
    const reverse = byKey.get(`${row.target_mpn}|${row.source_mpn}`);
    if (!reverse) {
      failures.push(`missing reverse ${row.source_mpn} -> ${row.target_mpn}`);
      continue;
    }
    if (reverse.equivalence_type !== row.equivalence_type) {
      failures.push(`equivalence_type mismatch ${row.source_mpn}<->${row.target_mpn}`);
    }
    if (reverse.mount_compatible !== row.mount_compatible) {
      failures.push(`mount_compatible mismatch ${row.source_mpn}<->${row.target_mpn}`);
    }
  }
  return failures;
}
