import { MAX_OWN_REQUEST_CHARS } from "@boros/kernel";
import {
  MAX_EXAMINED_SENTENCES,
  MAX_IMPROVEMENTS,
  MAX_MARKET_ENTRIES,
  MAX_OUT_SENTENCES,
  MAX_POINTS,
  MAX_SAID_SENTENCES,
  MAX_STAGES,
  MAX_STATEMENTS,
  MAX_UNITS,
  MAX_UNSETTLED,
} from "../requests/interview-answer.ts";
import type { InterviewAnswerEntry } from "../requests/interview-home.ts";
import { CHECK_WITH_EVERY_FIELD, interviewAnswerEntry } from "./kept-interviews.ts";

function repeatOverLimit<Repeated>(entries: readonly Repeated[], limit: number): Repeated[] {
  return Array.from({ length: limit + 1 }, () => entries).flat();
}

export function answerOverEveryLimit(): InterviewAnswerEntry {
  const { answer: asChecked } = CHECK_WITH_EVERY_FIELD;
  const long = " two  spaces\n".repeat(MAX_OWN_REQUEST_CHARS);
  const page = { kind: "page", address: long, quote: "" } as const;
  return interviewAnswerEntry({
    shown: long,
    checked: {
      ...CHECK_WITH_EVERY_FIELD,
      answer: {
        ...asChecked,
        understood: long,
        said: repeatOverLimit([long, ""], MAX_SAID_SENTENCES),
        behaviour: repeatOverLimit([{ id: "b1", statement: long }], MAX_STATEMENTS),
        decided: repeatOverLimit(asChecked.decided, MAX_POINTS).map((point) => ({
          ...point,
          point: long,
          source: { kind: "code", path: " ", line: 0, quote: long },
        })),
        improvements: repeatOverLimit(asChecked.improvements, MAX_IMPROVEMENTS).map((improvement) => ({
          ...improvement,
          source: page,
          statements: [],
        })),
        examined: repeatOverLimit([long], MAX_EXAMINED_SENTENCES),
        market: repeatOverLimit([{ id: "m1", does: long, source: page }], MAX_MARKET_ENTRIES),
        out: repeatOverLimit([long], MAX_OUT_SENTENCES),
        stages: repeatOverLimit([{ id: "s1", name: long, ends: long, why: long }], MAX_STAGES),
        units: repeatOverLimit([{ name: long, why: long, holds: [], after: [] }], MAX_UNITS),
        unsettled: repeatOverLimit([{ what: long, why: long, taken: long }], MAX_UNSETTLED),
      },
    },
    research: {
      kind: "made",
      questionsThatLeft: [long],
      findings: [{ claim: long, address: "no address", quote: long }],
    },
  });
}
