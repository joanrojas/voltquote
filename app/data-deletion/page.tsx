import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/legal-page";

export const metadata: Metadata = {
  title: "Eliminación de datos — VoltQuote MX",
  description: "Cómo pedir que se borren datos personales recibidos por correo o WhatsApp en VoltQuote.",
};

export default function DataDeletionPage() {
  return (
    <LegalPage title="Eliminación de datos personales" testId="data-deletion-page">
      <p>
        Esta página explica cómo pedir que se borren datos personales ligados a una solicitud de
        cotización. No hace falta iniciar sesión para leerla.
      </p>

      <h3 className="text-base font-semibold text-ink-950">A quién pedirlo</h3>
      <p>
        VoltQuote no publica un correo de privacidad. Pide la eliminación a la distribuidora que recibió
        tu mensaje por correo o WhatsApp. Esa distribuidora es quien usa VoltQuote para cotizar y quien
        puede ubicar la solicitud en su bandeja.
      </p>

      <h3 className="text-base font-semibold text-ink-950">Qué incluir en la solicitud</h3>
      <ul className="list-disc space-y-2 pl-5">
        <li>El canal: correo o WhatsApp.</li>
        <li>El teléfono o correo desde el que escribiste.</li>
        <li>La fecha aproximada del mensaje y, si lo tienes, el asunto o el folio de cotización.</li>
        <li>Qué datos quieres que se borren: contacto, texto del mensaje, adjuntos o la cotización.</li>
      </ul>

      <h3 className="text-base font-semibold text-ink-950">Qué datos pueden estar guardados</h3>
      <ul className="list-disc space-y-2 pl-5">
        <li>El teléfono o correo del remitente, usado para intentar reconocer al comprador.</li>
        <li>El texto de la solicitud, la transcripción de una nota de voz o el texto leído de un adjunto.</li>
        <li>Adjuntos de la solicitud y, cuando aplica, la foto o el PDF original.</li>
        <li>La cotización armada para esa distribuidora.</li>
      </ul>

      <h3 className="text-base font-semibold text-ink-950">Qué no hace esta página</h3>
      <p>
        Esta página no borra datos por sí sola y no cambia la recepción de webhooks. El detalle de qué
        trata VoltQuote está en{" "}
        <a href="/privacy" className="text-copper-700 underline">
          /privacy
        </a>
        .
      </p>

      <section lang="en" className="space-y-3 border-t border-slate-200 pt-6">
        <h3 className="text-base font-semibold text-ink-950">Data deletion (English)</h3>
        <p>
          VoltQuote does not publish a privacy email. Ask the distributor that received your email or
          WhatsApp message to delete the personal data. Include the channel, the phone or email you wrote
          from, the approximate date, and whether you want the contact, message text, attachments, or
          quote removed.
        </p>
        <p>
          This page does not delete data by itself. See{" "}
          <a href="/privacy" className="text-copper-700 underline">
            /privacy
          </a>{" "}
          for what VoltQuote stores from inbound requests.
        </p>
      </section>
    </LegalPage>
  );
}
