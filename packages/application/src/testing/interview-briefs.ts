import { CommitIdSchema, InstantSchema, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import type { StoredEvent } from "../ports.ts";
import { type AnswerOfIssue, listNewestAnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import {
  MAX_EXAMINED_SENTENCE_CHARS,
  MAX_EXAMINED_SENTENCES,
  MAX_IMPROVEMENT_ASKED_CHARS,
  MAX_IMPROVEMENT_BETTER_CHARS,
  MAX_IMPROVEMENT_COST_CHARS,
  MAX_IMPROVEMENT_REASON_CHARS,
  MAX_IMPROVEMENTS,
  MAX_MARKET_DOES_CHARS,
  MAX_MARKET_ENTRIES,
  MAX_OUT_SENTENCE_CHARS,
  MAX_OUT_SENTENCES,
  MAX_POINT_CHARS,
  MAX_POINT_REASON_CHARS,
  MAX_POINT_TAKEN_CHARS,
  MAX_POINTS,
  MAX_QUOTE_CHARS,
  MAX_SAID_SENTENCE_CHARS,
  MAX_SAID_SENTENCES,
  MAX_STAGE_ENDS_CHARS,
  MAX_STAGE_NAME_CHARS,
  MAX_STAGE_WHY_CHARS,
  MAX_STAGES,
  MAX_STATEMENT_CHARS,
  MAX_STATEMENTS,
  MAX_STATEMENTS_OF_IMPROVEMENT,
  MAX_UNDERSTOOD_CHARS,
  MAX_UNIT_WHY_CHARS,
  MAX_UNITS,
  MAX_UNSETTLED,
  MAX_UNSETTLED_TAKEN_CHARS,
  MAX_UNSETTLED_WHAT_CHARS,
  MAX_UNSETTLED_WHY_CHARS,
} from "../requests/interview-answer.ts";
import { checkInterviewAnswer } from "../requests/interview-checks.ts";
import type { FittedInterviewAnswer } from "../requests/interview-fitting.ts";
import { type InterviewBriefInput, writeInterviewBrief } from "../rounds/interview-brief.ts";
import { fittedInterviewAnswerFrom } from "./interviews.ts";
import { historyToldBy } from "./signals.ts";
import { lookAt, passed, planned } from "./stored.ts";

export const COMMIT_OF_INTERVIEW = "c".repeat(40);
export const NOW_OF_INTERVIEW = 100 * MS_PER_DAY;

const LONGEST_NAME_OF_UNIT_CHARS = 40;

export function interviewBriefInput(changed: Partial<InterviewBriefInput> = {}): InterviewBriefInput {
  return {
    trunk: "main",
    commit: CommitIdSchema.parse(COMMIT_OF_INTERVIEW),
    now: InstantSchema.parse(NOW_OF_INTERVIEW),
    textsOfGuideFiles: new Map(),
    histories: [],
    issuesRead: new Map(),
    command: "Sell maps beside the books.",
    guidance: "Settle first what is wanted.\n",
    ...changed,
  };
}

export function openingOfInterview(changed: Partial<InterviewBriefInput> = {}): string {
  const written = writeInterviewBrief(interviewBriefInput(changed));
  if (written.kind !== "written") throw new Error(`The brief is too long: ${JSON.stringify(written)}`);
  return written.brief.opening;
}

const COMMIT_OF_CHANGE = "a".repeat(40);
const EVENTS_UP_TO_ENTRY = [
  { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } },
  { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." },
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step: 0, commit: COMMIT_OF_CHANGE },
  {
    type: "ChangeAssessed",
    head: COMMIT_OF_CHANGE,
    because: "It is small.",
    files: 1,
    lines: 1,
    tier: "T1",
    reviewer: { runtime: "fake" },
  },
  passed,
];

export function streamThatEntered(name: string, enteredAt: number, intent = "Sell books"): StoredEvent[] {
  return historyToldBy(name, [
    [1, { ...planned(), intent }],
    ...EVENTS_UP_TO_ENTRY.map((body) => [1, body] as const),
    [enteredAt, { type: "StreamMerged", commit: COMMIT_OF_CHANGE }],
  ]);
}

export function answersOfIssues(
  ...issues: (Pick<AnswerOfIssue, "number" | "title"> & Partial<AnswerOfIssue>)[]
) {
  const read = issues.map((issue) => ({
    changedAt: InstantSchema.parse(1),
    digest: "digest",
    answer: { kind: "not_known", why: "No file says it." } as const,
    ...issue,
  }));
  const commit = CommitIdSchema.parse(COMMIT_OF_INTERVIEW);
  const look = lookAt("issues-1", 1, NO_USAGE);
  return listNewestAnswersOfIssues([{ ...look, issues: { kind: "read", round: "1", commit, issues: read } }]);
}

const listOf = <Entry>(count: number, make: (index: number) => Entry): Entry[] =>
  Array.from({ length: count }, (_, index) => make(index));

export function interviewAnswerAtEveryLimit(): FittedInterviewAnswer {
  const longest = (chars: number) => filled('"Quoted" words. ', chars);
  const source = {
    kind: "code",
    path: "src/left-out.ts",
    line: 7,
    quote: filled("left out", MAX_QUOTE_CHARS),
  } as const;
  const nameOfUnit = (index: number) => filled(`unit-${index}-`, LONGEST_NAME_OF_UNIT_CHARS).toLowerCase();
  const answer = fittedInterviewAnswerFrom({
    asks: "project",
    understood: longest(MAX_UNDERSTOOD_CHARS),
    said: listOf(MAX_SAID_SENTENCES, () => longest(MAX_SAID_SENTENCE_CHARS)),
    behaviour: listOf(MAX_STATEMENTS, () => longest(MAX_STATEMENT_CHARS)),
    decided: listOf(MAX_POINTS, () => ({
      point: longest(MAX_POINT_CHARS),
      taken: longest(MAX_POINT_TAKEN_CHARS),
      reason: longest(MAX_POINT_REASON_CHARS),
      source,
      change: "one-way",
    })),
    improvements: listOf(MAX_IMPROVEMENTS, (index) => ({
      asked: longest(MAX_IMPROVEMENT_ASKED_CHARS),
      better: longest(MAX_IMPROVEMENT_BETTER_CHARS),
      reason: longest(MAX_IMPROVEMENT_REASON_CHARS),
      source,
      cost: longest(MAX_IMPROVEMENT_COST_CHARS),
      replaces: listOf(MAX_STATEMENTS / MAX_IMPROVEMENTS, (place) => `b${index * 6 + place + 1}`),
      statements: listOf(MAX_STATEMENTS_OF_IMPROVEMENT, () => longest(MAX_STATEMENT_CHARS)),
      unit: nameOfUnit(index),
    })),
    examined: listOf(MAX_EXAMINED_SENTENCES, () => longest(MAX_EXAMINED_SENTENCE_CHARS)),
    market: listOf(MAX_MARKET_ENTRIES, () => ({
      does: longest(MAX_MARKET_DOES_CHARS),
      source: { kind: "page", address: "https://example.com/left-out", quote: "left out of the brief" },
    })),
    out: listOf(MAX_OUT_SENTENCES, () => longest(MAX_OUT_SENTENCE_CHARS)),
    stages: listOf(MAX_STAGES, () => ({
      name: longest(MAX_STAGE_NAME_CHARS),
      ends: longest(MAX_STAGE_ENDS_CHARS),
      why: longest(MAX_STAGE_WHY_CHARS),
    })),
    units: listOf(MAX_UNITS, (index) => ({
      name: nameOfUnit(index),
      why: longest(MAX_UNIT_WHY_CHARS),
      holds: [
        ...listOf(MAX_STATEMENTS, (place) => `b${place + 1}`).filter(
          (_, place) => place % MAX_UNITS === index,
        ),
        ...listOf(MAX_POINTS, (place) => `d${place + 1}`),
      ],
      after: listOf(index, nameOfUnit),
    })),
    unsettled: listOf(MAX_UNSETTLED, () => ({
      what: longest(MAX_UNSETTLED_WHAT_CHARS),
      why: longest(MAX_UNSETTLED_WHY_CHARS),
      taken: longest(MAX_UNSETTLED_TAKEN_CHARS),
    })),
  });
  const files = new Map([[source.path, source.quote]]);
  const fetches = [
    {
      status: "answered",
      address: "https://example.com/left-out",
      text: "left out of the brief",
    } as const,
  ];
  const check = checkInterviewAnswer({ answer, streams: [], files, fetches });
  if (check.kind === "refused") throw new Error(check.why);
  return check.answer;
}
