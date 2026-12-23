import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/legal-page";

export const metadata: Metadata = {
  title: "Aviso de privacidad — VoltQuote MX",
  description: "Cómo VoltQuote trata solicitudes por correo y WhatsApp, datos de contacto, adjuntos y cotizaciones.",
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Aviso de privacidad" testId="privacy-page">
      <p>
        VoltQuote es una mesa de cotizaciones para distribuidoras de material eléctrico. Esta página describe
        solo lo que el producto hace hoy con solicitudes por correo y WhatsApp, datos de contacto del
        remitente, adjuntos y cotizaciones. No hace falta iniciar sesión para leerla.
      </p>

      <h3 className="text-base font-semibold text-ink-950">Qué datos se reciben</h3>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          Correo: el remitente, el asunto, el texto del mensaje y los adjuntos que llegan al buzón de la
          distribuidora.
        </li>
        <li>
          WhatsApp: el número del remitente y el contenido del mensaje, por la API oficial de WhatsApp
          Business Cloud. Puede ser texto, una nota de voz, una foto o un documento.
        </li>
        <li>
          Datos de contacto del directorio de la distribuidora, como nombre, teléfono de WhatsApp y correo,
          cuando ya están registrados para ese comprador.
        </li>
      </ul>

      <h3 className="text-base font-semibold text-ink-950">Para qué se usan</h3>
      <ul className="list-disc space-y-2 pl-5">
        <li>Abrir una solicitud de cotización en la bandeja de esa distribuidora.</li>
        <li>
          Buscar al comprador solo si hay una coincidencia exacta de teléfono o correo dentro de la misma
          distribuidora. Si no hay una sola coincidencia, la solicitud queda como «Cliente sin asignar».
        </li>
        <li>
          Leer partidas de material a partir del texto, de una transcripción de nota de voz, del texto
          extraído de una foto o PDF, o de un Excel/CSV. Los precios, impuestos y existencias se calculan
          con el catálogo de la distribuidora, no con el mensaje.
        </li>
        <li>
          Evitar duplicar el mismo mensaje y, en correo, enlazar respuestas del mismo hilo.
        </li>
        <li>
          Mostrar al vendedor el texto original y, cuando hay una foto o un PDF, el archivo original junto
          a las partidas.
        </li>
      </ul>

      <h3 className="text-base font-semibold text-ink-950">Qué se guarda</h3>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          La cotización: canal, texto de la solicitud, partidas, precios de esa distribuidora y el
          comprador asignado o «Cliente sin asignar».
        </li>
        <li>
          Un registro del mensaje recibido, con el identificador del proveedor, el remitente y el asunto
          cuando existen, aislado por distribuidora.
        </li>
        <li>
          Cuando la solicitud trae una foto o un PDF, el archivo original para compararlo con las
          partidas. Esos archivos no se pueden modificar ni borrar desde la aplicación.
        </li>
        <li>
          En correo y WhatsApp, los adjuntos se leen para armar la cotización. Lo que no se puede usar se
          nombra en un aviso; no se descarta en silencio.
        </li>
      </ul>

      <h3 className="text-base font-semibold text-ink-950">Quién puede verlos</h3>
      <p>
        Cada distribuidora ve solo sus propias solicitudes, compradores y archivos. VoltQuote no usa estos
        datos para enviar mensajes a compradores por la API de WhatsApp mientras ese canal en vivo no esté
        autorizado. Los registros técnicos no incluyen teléfonos, correos, PIN ni tokens.
      </p>

      <h3 className="text-base font-semibold text-ink-950">Cómo pedir que se borren</h3>
      <p>
        No hay un correo de privacidad publicado en VoltQuote. Pide la eliminación a la distribuidora que
        recibió el mensaje. Las instrucciones están en{" "}
        <a href="/data-deletion" className="text-copper-700 underline">
          /data-deletion
        </a>
        .
      </p>

      <section lang="en" className="space-y-3 border-t border-slate-200 pt-6">
        <h3 className="text-base font-semibold text-ink-950">Privacy notice (English)</h3>
        <p>
          VoltQuote is a quoting desk for electrical distributors. This page describes only what the product
          does today with inbound email and WhatsApp messages, sender contact details, attachments, and
          quotes. You do not need to sign in to read it.
        </p>
        <p>
          Email intake stores the sender, subject, message text, and attachments sent to the distributor
          inbox. WhatsApp intake uses the official WhatsApp Business Cloud API and stores the sender phone
          number plus the message: text, a voice-note transcript, text extracted from a photo or PDF, or a
          spreadsheet. VoltQuote matches a buyer only by one exact phone or email in the same distributor.
          Otherwise the quote stays unassigned. Quote prices come from that distributor catalog.
        </p>
        <p>
          Each distributor can see only its own requests, customers, and files. There is no published
          privacy email. To ask for deletion, contact the distributor that received the message. See{" "}
          <a href="/data-deletion" className="text-copper-700 underline">
            /data-deletion
          </a>
          .
        </p>
      </section>
    </LegalPage>
  );
}
