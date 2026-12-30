export type Line = Readonly<Record<string, unknown>>;

export type Holder = Readonly<{
  name: string;
  read: "event" | "command";
  line: Line;
  inOutcome: boolean;
  inFinding?: true;
  fields: readonly NewField[];
}>;

export const FINDING_OF_LINE: Line = {
  path: "src/price.ts",
  problem: "The price is rounded too early.",
  evidence: "A price of 10.05 with half off gives 5.03.",
};

const DIAGNOSIS = {
  cause: "The price is turned into dollars twice.",
  evidence: "The test of the price reads 0.0502.",
  advice: "Turn the cents into dollars in one place.",
};

const COMMIT = "1111111111111111111111111111111111111111";
const POLICY_HASH = "5555555555555555";
const STREAM = "orders-page";
const INTENT = "Add a page that lists the orders of the shop.";
const PLAN = [
  { title: "Add the list of orders", instructions: "Add a page that lists the orders, newest first." },
];
const USAGE = {
  inputTokens: 2400,
  cacheWriteTokens: 300,
  cacheReadTokens: 4000,
  outputTokens: 450,
  costMicroUsd: 42000,
  durationMs: 64000,
  turns: 7,
};
const ROUTE = { runtime: "claude", model: "model-a" };
const RAN = { step: 0, attempt: 1, usage: USAGE };
export const VALID = {
  base: COMMIT,
  commit: COMMIT,
  gates: ["types", "tests"],
  remote: true,
  onto: COMMIT,
  corrects: STREAM,
  policyHash: POLICY_HASH,
  borosCommit: COMMIT,
  partOfBoros: { kind: "rule", name: "no-comment", paths: ["lint-rules/no-comment.grit"] },
  causeLiesIn: { kind: "boros", part: { kind: "gate", name: "rules", paths: [] } },
  newVersionRuns: true,
  newVersion: { borosCommit: COMMIT, part: { kind: "gate", name: "rules", paths: [] } },
  orderedToGoOn: true,
  trunkUnder: COMMIT,
  outsideCause: { kind: "gate", gate: "tests", judgedBy: "checks" },
  outsideTryBecause: { kind: "gone_on_stream", stream: STREAM },
  outsideTry: { number: 1, because: { kind: "gone_on_stream", stream: STREAM }, asksAgain: "gates" },
};
export type NewField = keyof typeof VALID;

export const HOLDERS: readonly Holder[] = [
  {
    name: "StreamOpened",
    read: "event",
    line: { type: "StreamOpened", intent: INTENT },
    inOutcome: false,
    fields: ["corrects"],
  },
  {
    name: "StreamPlanned",
    read: "event",
    line: { type: "StreamPlanned", intent: INTENT, plan: PLAN },
    inOutcome: false,
    fields: ["corrects"],
  },
  {
    name: "PlanningStarted",
    read: "event",
    line: { type: "PlanningStarted", route: ROUTE },
    inOutcome: false,
    fields: ["policyHash", "borosCommit"],
  },
  {
    name: "RunStarted",
    read: "event",
    line: { type: "RunStarted", step: 0, attempt: 1, route: ROUTE },
    inOutcome: false,
    fields: ["policyHash", "borosCommit"],
  },
  {
    name: "DiagnosisStarted",
    read: "event",
    line: {
      type: "DiagnosisStarted",
      step: 0,
      feedback: { kind: "run_failed", why: "It does not build." },
      route: ROUTE,
    },
    inOutcome: false,
    fields: ["policyHash", "borosCommit"],
  },
  {
    name: "ChangeAssessed",
    read: "event",
    line: {
      type: "ChangeAssessed",
      head: COMMIT,
      tier: "T2",
      because: "package.json is T2.",
      files: 2,
      lines: 12,
      reviewer: ROUTE,
    },
    inOutcome: false,
    fields: ["policyHash", "borosCommit"],
  },
  {
    name: "RunSucceeded",
    read: "event",
    line: { type: "RunSucceeded", ...RAN, summary: "Done." },
    inOutcome: false,
    fields: ["base", "partOfBoros"],
  },
  {
    name: "RunFailed",
    read: "event",
    line: { type: "RunFailed", ...RAN, why: "It does not build." },
    inOutcome: false,
    fields: ["base", "partOfBoros"],
  },
  {
    name: "RunWithoutTurn",
    read: "event",
    line: { type: "RunWithoutTurn", ...RAN, why: "The session could not start." },
    inOutcome: false,
    fields: ["base", "partOfBoros"],
  },
  {
    name: "RunOutOfReach",
    read: "event",
    line: { type: "RunOutOfReach", ...RAN, why: "Only the commit message is left." },
    inOutcome: false,
    fields: ["base"],
  },
  {
    name: "RunPastLimit",
    read: "event",
    line: { type: "RunPastLimit", ...RAN, why: "It passed its time limit.", timeWentTo: "model" },
    inOutcome: false,
    fields: ["base"],
  },
  {
    name: "RunBlockedOutside",
    read: "event",
    line: { type: "RunBlockedOutside", ...RAN, why: "Every program aborts when it starts." },
    inOutcome: false,
    fields: ["base"],
  },
  {
    name: "RunPostponed",
    read: "event",
    line: { type: "RunPostponed", ...RAN, runtime: "claude", until: 1766704000000, why: "Out of quota." },
    inOutcome: false,
    fields: ["base"],
  },
  {
    name: "StepDiagnosed",
    read: "event",
    line: { type: "StepDiagnosed", step: 0, ...DIAGNOSIS, usage: USAGE },
    inOutcome: false,
    fields: ["partOfBoros"],
  },
  {
    name: "a finding of ReviewRejected",
    read: "event",
    line: { type: "ReviewRejected", round: 1, findings: [FINDING_OF_LINE], usage: USAGE },
    inOutcome: false,
    inFinding: true,
    fields: ["partOfBoros"],
  },
  {
    name: "StreamParked",
    read: "event",
    line: { type: "StreamParked", reason: "attempts_exhausted", detail: "The tests do not pass." },
    inOutcome: false,
    fields: ["causeLiesIn", "borosCommit", "outsideCause"],
  },
  {
    name: "StreamResumed",
    read: "event",
    line: { type: "StreamResumed" },
    inOutcome: false,
    fields: ["newVersion", "orderedToGoOn", "outsideTry"],
  },
  {
    name: "GatesPassed",
    read: "event",
    line: { type: "GatesPassed", purpose: "step" },
    inOutcome: false,
    fields: ["commit", "gates", "remote", "trunkUnder"],
  },
  {
    name: "StreamRebased",
    read: "event",
    line: { type: "StreamRebased", head: COMMIT },
    inOutcome: false,
    fields: ["onto"],
  },
  {
    name: "OpenStream",
    read: "command",
    line: { type: "OpenStream", intent: INTENT },
    inOutcome: false,
    fields: ["corrects"],
  },
  {
    name: "PlanStream",
    read: "command",
    line: { type: "PlanStream", intent: INTENT, plan: PLAN },
    inOutcome: false,
    fields: ["corrects"],
  },
  {
    name: "ResumeStream",
    read: "command",
    line: { type: "ResumeStream" },
    inOutcome: false,
    fields: ["newVersionRuns", "outsideTryBecause"],
  },
  {
    name: "ReportRun",
    read: "command",
    line: { type: "ReportRun", ask: 1, outcome: { kind: "succeeded", summary: "Done." }, usage: USAGE },
    inOutcome: false,
    fields: ["base"],
  },
  {
    name: "the outcome succeeded of ReportRun",
    read: "command",
    line: { type: "ReportRun", ask: 1, outcome: { kind: "succeeded", summary: "Done." }, usage: USAGE },
    inOutcome: true,
    fields: ["partOfBoros"],
  },
  {
    name: "the outcome failed of ReportRun",
    read: "command",
    line: { type: "ReportRun", ask: 1, outcome: { kind: "failed", why: "It fails." }, usage: USAGE },
    inOutcome: true,
    fields: ["partOfBoros"],
  },
  {
    name: "the outcome diagnosed of ReportDiagnosis",
    read: "command",
    line: { type: "ReportDiagnosis", ask: 1, outcome: { kind: "diagnosed", ...DIAGNOSIS }, usage: USAGE },
    inOutcome: true,
    fields: ["partOfBoros"],
  },
  {
    name: "a finding of the outcome rejected of ReportReview",
    read: "command",
    line: {
      type: "ReportReview",
      ask: 1,
      outcome: { kind: "rejected", findings: [FINDING_OF_LINE] },
      usage: USAGE,
    },
    inOutcome: true,
    inFinding: true,
    fields: ["partOfBoros"],
  },
  {
    name: "the outcome passed of ReportGates",
    read: "command",
    line: { type: "ReportGates", ask: 1, outcome: { kind: "passed" } },
    inOutcome: true,
    fields: ["commit", "gates", "remote", "trunkUnder"],
  },
  {
    name: "the outcome rebased of ReportIntegration",
    read: "command",
    line: { type: "ReportIntegration", ask: 1, outcome: { kind: "rebased", head: COMMIT } },
    inOutcome: true,
    fields: ["onto"],
  },
];
