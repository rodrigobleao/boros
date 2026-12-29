import type { Application } from "../ports.ts";

export type EndOfPass = "well" | "failed" | "closing";

export function nameEndOfPass(
  { closing }: Pick<Application, "closing">,
  failures: readonly unknown[],
): EndOfPass {
  if (failures.length > 0) return "failed";
  return closing?.hasBegun() ? "closing" : "well";
}
