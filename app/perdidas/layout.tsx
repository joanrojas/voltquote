import type { ReactNode } from "react";
import { ResultsTabs } from "@/components/analytics/results-tabs";

export default function PerdidasLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <ResultsTabs active="perdidas" />
      {children}
    </>
  );
}
