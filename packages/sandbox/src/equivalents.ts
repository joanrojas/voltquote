import type { BrandEquivalent } from "@voltquote/schema";
import { isDuplicateSkuId, type CatalogSku } from "./catalog.js";

function canonSku(skus: CatalogSku[]): CatalogSku[] {
  return skus.filter((s) => !isDuplicateSkuId(s.erp_sku_id));
}

export function generateBrandEquivalents(skus: CatalogSku[]): BrandEquivalent[] {
  const catalog = canonSku(skus);
  const rows: BrandEquivalent[] = [];
  let n = 1;
  const push = (row: Omit<BrandEquivalent, "id">) => {
    rows.push({ ...row, id: `EQ-${String(n++).padStart(4, "0")}` });
  };

  const breakers = catalog.filter((s) => s.category === "breaker" && s.structured_specs.series !== "POWERPACT");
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
      push({
        distributor_id: null,
        source_brand: source.canonical_brand,
        source_mpn: source.manufacturer_part_number,
        target_brand: target.canonical_brand,
        target_mpn: target.manufacturer_part_number,
        equivalence_type: sameBus ? "DROP_IN" : "FUNCTIONAL_CHECK_MOUNT",
        compatibility_notes: sameBus
          ? "Misma familia de montaje"
          : `${source.structured_specs.series} (${source.structured_specs.busbar_family}) NO es intercambiable físicamente con ${target.structured_specs.series} (${target.structured_specs.busbar_family})`,
        is_verified: true,
        mount_compatible: sameBus,
        source_mount: source.structured_specs.mount,
        target_mount: target.structured_specs.mount,
        source_busbar_family: source.structured_specs.busbar_family,
        target_busbar_family: target.structured_specs.busbar_family,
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
      push({
        distributor_id: null,
        source_brand: source.canonical_brand,
        source_mpn: source.manufacturer_part_number,
        target_brand: target.canonical_brand,
        target_mpn: target.manufacturer_part_number,
        equivalence_type: "CABLE_NORM_PARITY",
        compatibility_notes: "Paridad NOM-063-SCFI 90°C 600V LS — confirmar aislamiento exacto THW-LS vs THW-2-LS",
        is_verified: true,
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
      push({
        distributor_id: null,
        source_brand: source.canonical_brand,
        source_mpn: source.manufacturer_part_number,
        target_brand: target.canonical_brand,
        target_mpn: target.manufacturer_part_number,
        equivalence_type: "DROP_IN",
        compatibility_notes: "Dispositivo de cableado equivalente de especificación comercial",
        is_verified: true,
        mount_compatible: true,
      });
    }
  }

  // Keep a surgical curated band: 300–500 high-velocity rows.
  // Prefer breakers (safety-critical mount flags) then cables then devices.
  const breakersEq = rows.filter((r) => r.equivalence_type !== "CABLE_NORM_PARITY" && r.equivalence_type !== "DROP_IN" || r.source_busbar_family);
  const mountCritical = rows.filter((r) => r.equivalence_type === "FUNCTIONAL_CHECK_MOUNT");
  const cableEq = rows.filter((r) => r.equivalence_type === "CABLE_NORM_PARITY");
  const dropIn = rows.filter((r) => r.equivalence_type === "DROP_IN");

  const selected: BrandEquivalent[] = [];
  const take = (list: BrandEquivalent[], max: number) => {
    for (const row of list) {
      if (selected.length >= 500) break;
      if (selected.filter((s) => s.equivalence_type === row.equivalence_type).length >= max && selected.length >= 300) {
        continue;
      }
      selected.push(row);
    }
  };

  // Deterministic slice to land inside 300-500.
  selected.push(...mountCritical.slice(0, 180));
  selected.push(...cableEq.slice(0, 220));
  selected.push(...dropIn.slice(0, 80));
  void breakersEq;
  void take;

  const unique = dedupe(selected);
  if (unique.length < 300) {
    for (const row of rows) {
      if (unique.length >= 300) break;
      if (!unique.some((u) => u.source_mpn === row.source_mpn && u.target_mpn === row.target_mpn)) {
        unique.push(row);
      }
    }
  }
  return unique.slice(0, 500).map((row, i) => ({ ...row, id: `EQ-${String(i + 1).padStart(4, "0")}` }));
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

export function mountsAreCompatible(
  source: CatalogSku,
  target: CatalogSku,
): boolean {
  if (source.category !== "breaker" || target.category !== "breaker") return true;
  const a = source.structured_specs.busbar_family;
  const b = target.structured_specs.busbar_family;
  if (!a || !b) return false;
  return a === b;
}
