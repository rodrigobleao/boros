import type { Diagnosis } from "@boros/kernel";
import { listPartsOfDiagnosis } from "./failures-told.ts";

const DIAGNOSED =
  "Someone who read the work of the first tries at this step, and wrote none, says why they did not pass. It was said before any later try, and knows nothing of what the checks answered since:";

export function diagnosisTold(diagnosis: Diagnosis | undefined): string {
  if (!diagnosis) return "";
  return [DIAGNOSED, listPartsOfDiagnosis(diagnosis)].join("\n");
}
