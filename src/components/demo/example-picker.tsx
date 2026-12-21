"use client";

import { useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Dialog } from "@/components/ui/dialog";

export interface DemoExample {
  id: string;
  title: string;
  channel: string;
  projectName: string;
  pastedText: string;
}

export const DEMO_EXAMPLES: DemoExample[] = [
  {
    id: "mostrador-qo",
    title: "Mostrador: pastillas QO y cable Viakon",
    channel: "WhatsApp",
    projectName: "Mostrador Centro Monterrey",
    pastedText: [
      "Buen día, me cotizan porfa:",
      "3 pastillas QO de 20",
      "2 rollos cable 12 rojo THW Viakon",
      "gracias",
    ].join("\n"),
  },
  {
    id: "obra-comercial",
    title: "Obra comercial: 10 partidas mixtas",
    channel: "WhatsApp",
    projectName: "Nave Apodaca etapa 2",
    pastedText: [
      "Buen día, me cotizan porfa:",
      "8 pastillas QO 1P 20A Square D",
      "3 rollos cable 12 rojo THW Viakon",
      "40m poliducto naranja 3/4",
      "1 centro de carga QOD6 empotrar",
      "10 contactos duplex comercial Leviton blanco",
      "6 tramos tubo conduit pared delgada 3/4",
      "2 contactores TeSys D 18A bobina 220V",
      "4 fusibles FRS-R 30A Bussmann",
      "5 luminarias LED T8 18W",
      "1 gabinete metalico NEMA 1 303020",
      "gracias",
    ].join("\n"),
  },
  {
    id: "acometida-condumex",
    title: "Acometida: 100 m cable Condumex",
    channel: "Mostrador",
    projectName: "Acometida Santa Catarina",
    pastedText: "cotízame 100 metros del cable 12 negro THW Condumex rollo 100m",
  },
];

export function ExamplePicker({
  disabled,
  busy,
  onPick,
}: {
  disabled?: boolean;
  busy?: boolean;
  onPick: (example: DemoExample) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <ActionButton
        variant="copper"
        disabled={disabled}
        busy={busy}
        busyLabel="Cargando ejemplo…"
        data-testid="probar-un-ejemplo"
        onClick={() => setOpen(true)}
      >
        Probar un ejemplo
      </ActionButton>
      <Dialog
        open={open}
        title="Probar un ejemplo"
        description="Carga una RFQ mexicana realista pegando texto nuevo. No borra ni modifica las cotizaciones que ya están en la bandeja."
        onClose={() => setOpen(false)}
      >
        <ul className="space-y-2" data-testid="example-picker-list">
          {DEMO_EXAMPLES.map((example) => (
            <li key={example.id}>
              <button
                type="button"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left hover:border-copper-500 hover:bg-orange-50"
                data-testid={`example-${example.id}`}
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  onPick(example);
                }}
              >
                <span className="block text-sm font-medium text-ink-950">{example.title}</span>
                <span className="mt-0.5 block text-xs text-slate-500">
                  {example.channel} · {example.projectName}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
