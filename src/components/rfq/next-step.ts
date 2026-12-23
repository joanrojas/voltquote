import type { ApprovalGateResult, RfqWorkspaceResponse } from "@/lib/types";

/** The single next step of a quote. The server still decides whether each action is allowed. */
export type NextStepId =
  | "assign-customer"
  | "review-lines"
  | "add-lines"
  | "review-credit"
  | "approve"
  | "mark-sent"
  | "record-result"
  | "export-order"
  | "back-to-inbox";

export interface NextStep {
  id: NextStepId;
  /** Lines the rep has to look at, in quote order. */
  lineIds: string[];
}

type NextStepInput = Pick<RfqWorkspaceResponse, "quote" | "quote_lines" | "approval_gates">;

/** Gates that still block the approval once the rep ticks the credit notice. */
export function pendingGates(data: Pick<NextStepInput, "quote" | "approval_gates">, creditAcknowledged = false): ApprovalGateResult[] {
  if (data.quote.status !== "DRAFT") return [];
  return data.approval_gates.filter((gate) => gate.blocked && !(gate.code === "CREDIT_HOLD" && creditAcknowledged));
}

export function nextStep(data: NextStepInput, creditAcknowledged = false): NextStep {
  const step = (id: NextStepId, lineIds: string[] = []): NextStep => ({ id, lineIds });
  switch (data.quote.status) {
    case "APPROVED":
      return step("mark-sent");
    case "SENT":
      return step("record-result");
    case "WON":
      return step("export-order");
    case "LOST":
      return step("back-to-inbox");
    default:
  }

  const gates = pendingGates(data, creditAcknowledged);
  const codes = new Set<string>(gates.map((gate) => gate.code));
  if (codes.has("UNASSIGNED_CUSTOMER")) return step("assign-customer");

  const flagged = new Set(gates.flatMap((gate) => gate.line_ids));
  if (flagged.size > 0) {
    return step("review-lines", data.quote_lines.filter((line) => flagged.has(line.id)).map((line) => line.id));
  }
  if (codes.has("NO_PRICED_LINES")) {
    const unpriced = data.quote_lines.filter((line) => line.status_override !== "DISCARDED").map((line) => line.id);
    return unpriced.length > 0 ? step("review-lines", unpriced) : step("add-lines");
  }
  if (codes.has("CREDIT_HOLD")) return step("review-credit");
  return step("approve");
}

export function reviewLinesLabel(count: number): string {
  return count === 1 ? "Revisar 1 línea pendiente" : `Revisar ${count} líneas pendientes`;
}

/** The preview cannot edit a draft, so its primary action leads to the step in the quote. */
export function draftStepLabel(step: NextStep): string {
  switch (step.id) {
    case "assign-customer":
      return "Ir a asignar cliente";
    case "review-lines":
      return step.lineIds.length === 1 ? "Ir a revisar 1 línea" : `Ir a revisar ${step.lineIds.length} líneas`;
    case "add-lines":
      return "Ir a agregar partidas";
    case "review-credit":
      return "Ir a revisar el crédito";
    default:
      return "Ir a aprobar la cotización";
  }
}
