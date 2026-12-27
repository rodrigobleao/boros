import type { Diagnosis, GateFailure } from "@boros/kernel";

export const WORK_OF_LAST_ATTEMPT_IS_HERE =
  "The work of the last attempt is in this folder, not committed: `git status` and `git diff` show it.";

export function describeRefusal({ gate, detail }: GateFailure): string {
  return `The check ${gate} refused the work. The end of what it printed:\n${detail}`;
}

export function listPartsOfDiagnosis({ cause, evidence, advice }: Diagnosis): string {
  return [`The cause: ${cause}`, `What shows it: ${evidence}`, `The advice: ${advice}`].join("\n");
}
