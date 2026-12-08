import type { Risk } from "@boros/shared";
import clsx from "clsx";
import { riskLook } from "../lib/risk";

/** A card's risk as a small chip; its tooltip says what the risk changes. */
export function RiskChip({ risk }: { risk: Risk }) {
  const { label, tooltip, className } = riskLook(risk);
  return (
    <span
      title={tooltip}
      className={clsx("inline-block rounded-full border px-2 text-xs whitespace-nowrap", className)}
    >
      {label}
    </span>
  );
}
