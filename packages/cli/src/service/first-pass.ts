import { join } from "node:path";
import { type Passes, saidBy, subjectThatMayWorkAgain, type Troubles } from "@boros/application";
import { writeWhole } from "@boros/jobs";
import { FIRST_PASS_FILE } from "../constants.ts";
import type { Holder } from "../installation/instance-lock.ts";

const SUBJECT_OF_FIRST_PASS = subjectThatMayWorkAgain("the file of the first pass of the work");

export function recordFirstPassThatEndedWell(
  passes: Passes,
  troubles: Troubles,
  dataDir: string,
  holder: Holder,
): Passes {
  let isRecorded = false;
  const writeFirstPassFile = () => {
    const wrong: string[] = [];
    try {
      writeWhole(join(dataDir, FIRST_PASS_FILE), { pid: holder.pid, startedAt: holder.startedAt });
      isRecorded = true;
    } catch (failure) {
      wrong.push(
        `That a pass of the work ended well could not be written, and is tried again when the next one does: ${saidBy(failure)}`,
      );
    }
    troubles.tell(SUBJECT_OF_FIRST_PASS, wrong);
  };
  return {
    ...passes,
    ended: (end) => {
      passes.ended(end);
      if (end === "well" && !isRecorded) writeFirstPassFile();
    },
  };
}
