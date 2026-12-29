import { saidBy } from "../log/troubles.ts";
import type { Application } from "../ports.ts";
import { nameEndOfPass } from "./end-of-pass.ts";
import type { Passes } from "./run.ts";

export const TROUBLE_SUBJECT_OF_THE_WORK = "the work";

export async function letWorkUnderWayEndAfter(
  { closing, troubles }: Pick<Application, "closing" | "troubles">,
  passes: Passes | undefined,
  workInRounds: () => Promise<void>,
): Promise<void> {
  try {
    await workInRounds();
  } finally {
    if (closing) {
      closing.beginClosing();
      passes?.began();
      const failures = await closing.listFailuresOnceWorkEnded();
      passes?.ended(nameEndOfPass({ closing }, failures));
      if (failures.length > 0) troubles.tell(TROUBLE_SUBJECT_OF_THE_WORK, failures.map(saidBy));
    }
  }
}
