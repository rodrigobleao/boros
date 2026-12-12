import type { Card } from "@boros/shared";
import clsx from "clsx";
import { priorityLook } from "../lib/card-face";

/** A card's priority as a small chip, stacked under its risk on the board (UI-47). */
export function PriorityChip({ card }: { card: Pick<Card, "priority" | "priorityCritical"> }) {
  const { label, className } = priorityLook(card);
  return (
    <span
      title={`${label} priority`}
      className={clsx("inline-block rounded-full border px-2 text-xs whitespace-nowrap", className)}
    >
      {label}
    </span>
  );
}
