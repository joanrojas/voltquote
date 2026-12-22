import type { CreditHoldView } from "@/lib/types";

export const CREDIT_ACK_ID = "credit-hold-ack";

/** Without `onCheck` the notice only informs: preview and quotes that are no longer drafts. */
export function CreditHoldNotice({
  hold,
  checked = false,
  onCheck,
}: {
  hold: CreditHoldView;
  checked?: boolean;
  onCheck?: (checked: boolean) => void;
}) {
  return (
    <div
      className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"
      role="alert"
      data-testid="credit-hold-notice"
    >
      <p>
        <strong>{hold.label}.</strong>{" "}
        {hold.acknowledged
          ? "El aviso se reconoció al aprobar la cotización."
          : "Consulta con crédito y cobranza antes de comprometer esta venta."}
      </p>
      {onCheck ? (
        <label className="mt-2 flex items-center gap-2 font-medium">
          <input
            id={CREDIT_ACK_ID}
            type="checkbox"
            checked={checked}
            onChange={(event) => onCheck(event.target.checked)}
          />
          Reconozco el aviso de crédito y quiero aprobar esta cotización
        </label>
      ) : null}
    </div>
  );
}
