import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Stage 2 contract stub. Production intake will verify Postmark inbound
 * webhook signatures and deduplicate on Message-ID. MVP web intake does not
 * depend on this route.
 */
export async function POST() {
  return NextResponse.json(
    {
      error: {
        code: "NOT_IMPLEMENTED",
        message: "Stage 2 Postmark inbound webhook — contrato reservado, no activo en este slice",
      },
    },
    { status: 501 },
  );
}
