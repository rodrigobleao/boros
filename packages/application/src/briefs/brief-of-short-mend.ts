import type { Continuation } from "@boros/kernel";
import type { Brief } from "../agent/run-contract.ts";
import type { AnsweredShortMend } from "../log/refused-change.ts";
import { type ChecksOfRun, describeChecksOfThisMachine, REPORT } from "./brief.ts";
import { COMMIT_MESSAGE_WRITTEN_BY_BOROS } from "./done-by-boros.ts";
import {
  describeStopToNewAgent,
  describeStopToSameAgent,
  repeatWhatLostRunWasAsked,
  type StartAfterLosses,
  tellNewAgentOfLosses,
} from "./earlier-tries-told.ts";
import { askForMissingTests, FRAME_OF_SHORT_MEND } from "./refused-once-committed.ts";

type ShortMendBriefInput = ChecksOfRun & {
  readonly guidance: string;
  readonly mend: AnsweredShortMend;
  readonly continues: Continuation;
  readonly afterLosses?: StartAfterLosses | undefined;
};

const TOLD_WITH_THE_LINES = { refusal: "", owed: "", howToSettle: "" };

export function briefOfShortMend(input: ShortMendBriefInput): Brief {
  const { mend, continues, afterLosses } = input;
  const asked = askForMissingTests(mend);
  const opening = [
    `${FRAME_OF_SHORT_MEND}\n\n${asked}`,
    describeChecksOfThisMachine(input),
    COMMIT_MESSAGE_WRITTEN_BY_BOROS,
    input.guidance.trim(),
    ...(afterLosses
      ? tellNewAgentOfLosses(afterLosses, continues, TOLD_WITH_THE_LINES)
      : [describeStopToNewAgent(continues)]),
    REPORT,
  ];
  const toldAgain = afterLosses
    ? repeatWhatLostRunWasAsked(afterLosses, continues, { refusal: asked, owed: "" })
    : (describeStopToSameAgent(continues) ?? asked);
  return {
    opening: opening.filter((part) => part.length > 0).join("\n\n"),
    followUp: `${toldAgain}\n\n${REPORT}`,
  };
}
