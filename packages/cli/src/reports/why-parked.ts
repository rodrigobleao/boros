import { oneLine } from "@boros/application";
import { withoutTerminalSequences } from "../history/history.ts";

const IT_REPORTED = " It reported: ";

export function showWhyParked(detail: string, gatePrinted = ""): string {
  // why: the parks of older logs hold in their detail what the gate printed; held by "says once what the gate printed when the detail of an older log holds it already"
  const isAlreadyInDetail = detail.includes(IT_REPORTED);
  const isBlank = withoutTerminalSequences(gatePrinted).trim() === "";
  return withoutTerminalSequences(
    oneLine(isAlreadyInDetail || isBlank ? detail : `${detail}${IT_REPORTED}${gatePrinted}`),
  );
}
