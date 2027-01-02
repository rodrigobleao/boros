import {
  CommitIdSchema,
  EffectIdSchema,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  type RunUsage,
} from "@boros/kernel";
import type { Origin, WorkStore } from "../ports.ts";
import type { InterviewCheck } from "../requests/interview-checks.ts";
import {
  type InterviewAcceptanceEntry,
  type InterviewAnswerEntry,
  type InterviewEntry,
  type InterviewId,
  InterviewIdSchema,
  type InterviewRunEntry,
} from "../requests/interview-home.ts";

type PassedCheck = Extract<InterviewCheck, { readonly kind: "passed" }>;

export const SHOP_OF_INTERVIEWS: Origin = {
  organization: OrganizationIdSchema.parse("acme"),
  project: ProjectIdSchema.parse("shop"),
};

export const interviewNamed = (id: string): InterviewId => InterviewIdSchema.parse(id);

const ORDERS = interviewNamed("orders");

export const COMMAND_AS_TYPED =
  '\n\n \t Sell the "books",  and the maps.\r\n\r\n\tNo  account is asked for: é, 😀, \u0000.\n  \n';

export const CHECK_WITH_EVERY_FIELD: PassedCheck = {
  kind: "passed",
  answer: {
    asks: "project",
    understood: "The owner wants the orders in a file",
    said: ["The file is a CSV", "It has a header"],
    behaviour: [
      { id: "b1", statement: "With two orders, the file has two lines after its header" },
      { id: "b2", statement: "With no order, the file has its header alone" },
    ],
    decided: [
      {
        id: "d2",
        point: "Which separator the file has",
        taken: "A comma",
        reason: "The other export has one",
        source: { kind: "code", path: "src/export.ts", line: 12, quote: 'const SEPARATOR = ",";' },
        change: "one-way",
      },
      {
        id: "d1",
        point: "Which end a line has",
        taken: "A line feed",
        reason: "A rule says it",
        source: { kind: "rule", path: "AGENTS.md", quote: "Every line ends with a line feed" },
        change: "costly",
      },
      {
        id: "d3",
        point: "Where the file is written",
        taken: "Beside the others",
        reason: "It is found there",
        source: { kind: "judgment" },
        change: "cheap",
      },
    ],
    improvements: [
      {
        id: "i1",
        asked: "The orders of one month",
        better: "The orders between two days",
        reason: "A quarter is asked for as often",
        source: {
          kind: "page",
          address: "https://example.com/export",
          quote: "pick the first and the last day",
        },
        cost: "One more field to fill in",
        replaces: ["b1"],
        statements: ["With two orders between the two days, the file has two lines after its header"],
        unit: "export-orders",
      },
    ],
    examined: ["A sheet with colours was looked at, and a plain file is read by every program"],
    market: [
      {
        id: "m1",
        does: "Another shop lets its owner pick two days",
        source: { kind: "page", address: "https://example.com/days", quote: "pick any two days of the year" },
      },
    ],
    out: ["No order is changed"],
    stages: [{ id: "s1", name: "Orders in a file", ends: "A file is read", why: "Every stage reads it" }],
    units: [
      { name: "export-orders", why: "Orders are read outside", holds: ["b1", "b2", "d1"], after: ["books"] },
      { name: "file-ends", why: "The file is whole", holds: ["d2", "d3"], after: ["export-orders"] },
    ],
    unsettled: [{ what: "Whether a refund is an order", why: "No file says it", taken: "It is left out" }],
    cutFields: ["understood", "said.0"],
  },
  pointsWithSourceNotFound: ["d3"],
  improvementsWithSourceNotFound: ["i2"],
  marketEntriesNotFound: 2,
  unitsWithManyPoints: ["file-ends"],
};

export function interviewAnswerEntry(changed: Partial<InterviewAnswerEntry> = {}): InterviewAnswerEntry {
  return {
    kind: "answer",
    ...SHOP_OF_INTERVIEWS,
    interview: ORDERS,
    keptAt: InstantSchema.parse(20),
    commandAsTyped: COMMAND_AS_TYPED,
    checked: CHECK_WITH_EVERY_FIELD,
    shown: "What was understood\n\n  The owner wants the orders in a file\n",
    commitRead: CommitIdSchema.parse("a".repeat(40)),
    research: {
      kind: "made",
      questionsThatLeft: ["How does a shop let its owner export orders?", "Which days can be picked?"],
      findings: [
        {
          claim: "A shop lets its owner pick two days",
          address: "https://example.com/days",
          quote: "pick any two days of the year",
        },
        {
          claim: "A shop sends its orders as a file",
          address: "https://example.com/orders",
          quote: "download every order as a file",
          question: 1,
        },
      ],
    },
    ...changed,
  };
}

export function interviewAcceptanceEntry(
  changed: Partial<InterviewAcceptanceEntry> = {},
): InterviewAcceptanceEntry {
  return {
    kind: "acceptance",
    ...SHOP_OF_INTERVIEWS,
    interview: ORDERS,
    keptAt: InstantSchema.parse(40),
    improvementsTaken: ["i1"],
    wordsForPoints: [{ point: "d2", words: "  A semicolon,\n since the sheet  reads it " }],
    unitsDropped: ["file-ends"],
    autonomy: { ofEveryUnit: "T1", ofUnits: [{ unit: "export-orders", tier: "T3" }] },
    ...changed,
  };
}

const USAGE_WITH_EVERY_FIELD: RunUsage = {
  inputTokens: 1_000,
  cacheWriteTokens: 200,
  cacheReadTokens: 3_000,
  outputTokens: 400,
  costMicroUsd: 70_000,
  durationMs: 9_000,
  turns: 5,
  commandsMs: 800,
  notKnown: true,
  longestSilenceMs: 700,
  toolOpenAtEnd: false,
  cacheWrite5mTokens: 120,
  cacheWrite1hTokens: 80,
  firstTurnCacheReadTokens: 60,
  largestContextTokens: 4_000,
  model: "large-model",
  refusals: { reads_only: 2 },
};

export function interviewRunEntry(
  run: string,
  { costMicroUsd = 70_000, ...changed }: Partial<InterviewRunEntry> & { costMicroUsd?: number } = {},
): InterviewRunEntry {
  return {
    kind: "run",
    ...SHOP_OF_INTERVIEWS,
    interview: ORDERS,
    keptAt: InstantSchema.parse(10),
    run: EffectIdSchema.parse(run),
    usage: { ...USAGE_WITH_EVERY_FIELD, costMicroUsd },
    ...changed,
  };
}

export const keepInterviewEntries = (store: WorkStore, ...entries: InterviewEntry[]) =>
  store.transaction(async (tx) => {
    for (const entry of entries) await tx.keepInterviewEntry(entry);
  });
export const interviewIn = (store: WorkStore, interview = ORDERS, origin = SHOP_OF_INTERVIEWS) =>
  store.transaction((tx) => tx.interviewOf(origin, interview));
export const runsOfInterviewsIn = (store: WorkStore, origin = SHOP_OF_INTERVIEWS) =>
  store.transaction((tx) => tx.runsOfInterviews(origin));
