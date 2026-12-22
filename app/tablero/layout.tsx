import type { ReactNode } from "react";
import { ResultsTabs } from "@/components/analytics/results-tabs";

export default function TableroLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <ResultsTabs active="tablero" />
      {children}
    </>
  );
}
