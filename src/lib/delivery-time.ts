import type { WorkspaceQuoteLine } from "./types";

export const DELIVERY_TIME_MAX_CHARS = 80;

/** Suggestions the rep can pick. Never applied on their own. */
export const DELIVERY_TIME_PICKS = [
  "Sobre pedido, 3 a 5 días hábiles",
  "Sobre pedido, 1 a 2 semanas",
  "Sobre pedido, 3 a 4 semanas",
] as const;

type DeliveryLine = Pick<
  WorkspaceQuoteLine,
  "delivery_time" | "matched_sku_id" | "requested_qty" | "requested_uom" | "flags"
>;

/** The delivery time a person confirmed for this exact SKU, quantity and unit, or null. */
export function confirmedDeliveryTime(line: DeliveryLine): string | null {
  const confirmation = line.delivery_time?.confirmation;
  if (!line.delivery_time || !confirmation || !line.matched_sku_id) return null;
  const holds =
    confirmation.sku_code === line.matched_sku_id &&
    confirmation.quantity === line.requested_qty &&
    confirmation.uom === line.requested_uom &&
    // A time given while there was stock does not cover running out of it.
    (confirmation.zero_stock || !line.flags.includes("ZERO_STOCK"));
  return holds ? line.delivery_time.text : null;
}

export function needsDeliveryReconfirm(line: DeliveryLine): boolean {
  return Boolean(line.delivery_time) && confirmedDeliveryTime(line) === null;
}

export function hasMountConflict(line: Pick<WorkspaceQuoteLine, "mount_warning" | "mount_compatible">): boolean {
  return Boolean(line.mount_warning) || line.mount_compatible === false;
}

/** Clears only the ZERO_STOCK cause; every other red cause is evaluated on its own. */
export function deliveryTimeCoversZeroStock(line: WorkspaceQuoteLine): boolean {
  return (
    line.flags.includes("ZERO_STOCK") &&
    line.unit_net_price > 0 &&
    line.line_subtotal > 0 &&
    !hasMountConflict(line) &&
    confirmedDeliveryTime(line) !== null
  );
}
