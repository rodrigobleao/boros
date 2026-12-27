import type { Diagnosis } from "@boros/kernel";

const DIAGNOSED =
  "Someone who read the work of the first tries at this step, and wrote none, says why they did not pass. It was said before any later try, and knows nothing of what the checks answered since:";

export function diagnosisTold(diagnosis: Diagnosis | undefined): string {
  if (!diagnosis) return "";
  return [
    DIAGNOSED,
    `The cause: ${diagnosis.cause}`,
    `What shows it: ${diagnosis.evidence}`,
    `The advice: ${diagnosis.advice}`,
  ].join("\n");
}
