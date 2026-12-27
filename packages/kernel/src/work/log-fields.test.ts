import { describe, expect, it } from "vitest";
import { StreamCommandSchema } from "./commands.ts";
import { StreamEventSchema } from "./events.ts";
import { MAX_GATE_NAME_CHARS } from "./plan.ts";
import { MAX_PASSED_GATES } from "./run.ts";

type NewField = "base" | "commit" | "gates" | "remote" | "onto" | "corrects" | "policyHash" | "borosCommit";

type Line = Readonly<Record<string, unknown>>;

type Holder = Readonly<{
  name: string;
  read: "event" | "command";
  line: Line;
  inOutcome: boolean;
  fields: readonly NewField[];
}>;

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
const VALID: Readonly<Record<NewField, unknown>> = {
  base: COMMIT,
  commit: COMMIT,
  gates: ["types", "tests"],
  remote: true,
  onto: COMMIT,
  corrects: STREAM,
  policyHash: POLICY_HASH,
  borosCommit: COMMIT,
};

const HOLDERS: readonly Holder[] = [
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
    fields: ["base"],
  },
  {
    name: "RunFailed",
    read: "event",
    line: { type: "RunFailed", ...RAN, why: "It does not build." },
    inOutcome: false,
    fields: ["base"],
  },
  {
    name: "RunWithoutTurn",
    read: "event",
    line: { type: "RunWithoutTurn", ...RAN, why: "The session could not start." },
    inOutcome: false,
    fields: ["base"],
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
    name: "GatesPassed",
    read: "event",
    line: { type: "GatesPassed", purpose: "step" },
    inOutcome: false,
    fields: ["commit", "gates", "remote"],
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
    name: "ReportRun",
    read: "command",
    line: { type: "ReportRun", ask: 1, outcome: { kind: "succeeded", summary: "Done." }, usage: USAGE },
    inOutcome: false,
    fields: ["base"],
  },
  {
    name: "the outcome passed of ReportGates",
    read: "command",
    line: { type: "ReportGates", ask: 1, outcome: { kind: "passed" } },
    inOutcome: true,
    fields: ["commit", "gates", "remote"],
  },
  {
    name: "the outcome rebased of ReportIntegration",
    read: "command",
    line: { type: "ReportIntegration", ask: 1, outcome: { kind: "rebased", head: COMMIT } },
    inOutcome: true,
    fields: ["onto"],
  },
];

const NEW_FIELDS: ReadonlySet<string> = new Set<NewField>([
  "base",
  "commit",
  "gates",
  "remote",
  "onto",
  "corrects",
  "policyHash",
  "borosCommit",
]);

const NOT_COMMIT_IDS: readonly unknown[] = [
  "",
  "1111111",
  "1".repeat(39),
  "1".repeat(41),
  "A".repeat(40),
  "g".repeat(40),
  42,
];
const NOT_POLICY_HASHES: readonly unknown[] = [
  "",
  "5".repeat(15),
  "5".repeat(17),
  "A".repeat(16),
  "g".repeat(16),
  `${"5".repeat(15)}g`,
  `g${"5".repeat(15)}`,
  42,
];
const NOT_STREAM_IDS: readonly unknown[] = ["", "-orders", "orders page", "orders/page", "o".repeat(65), 42];
const NOT_GATE_NAMES: readonly unknown[] = ["", "g".repeat(MAX_GATE_NAME_CHARS + 1), 42, null];
const WRONG_VALUES: Readonly<Record<NewField, readonly unknown[]>> = {
  base: NOT_COMMIT_IDS,
  commit: NOT_COMMIT_IDS,
  onto: NOT_COMMIT_IDS,
  corrects: NOT_STREAM_IDS,
  policyHash: NOT_POLICY_HASHES,
  borosCommit: NOT_COMMIT_IDS,
  remote: [false, "true", 1, null],
  gates: [...NOT_GATE_NAMES.map((name) => ["tests", name]), "tests", [["tests"]]],
};

function lineWithField(holder: Holder, field: NewField, written: unknown): Line {
  if (!holder.inOutcome) return { ...holder.line, [field]: written };
  return { ...holder.line, outcome: { ...Object(holder.line["outcome"]), [field]: written } };
}

function readLine(holder: Holder, line: Line) {
  return holder.read === "event" ? StreamEventSchema.safeParse(line) : StreamCommandSchema.safeParse(line);
}

function fieldsHeldBy(holder: Holder, read: unknown): Record<string, unknown> {
  return holder.inOutcome ? Object(Object(read)["outcome"]) : Object(read);
}

function isReadWith(holder: Holder, field: NewField, written: unknown): boolean {
  return readLine(holder, lineWithField(holder, field, written)).success;
}

describe("an event or a command written before the conditions of a stream were said", () => {
  it.each(HOLDERS)("$name reads as it did, with none of the new fields", (holder) => {
    const read = readLine(holder, holder.line);
    expect(read.success).toBe(true);
    expect(read.data).toEqual(holder.line);
    const held = Object.keys(fieldsHeldBy(holder, read.data));
    expect(held.filter((key) => NEW_FIELDS.has(key))).toEqual([]);
  });
});

describe("the conditions of a stream that an event or a command says", () => {
  it.each(HOLDERS)("$name reads back each of its new fields as written", (holder) => {
    for (const field of holder.fields) {
      const read = readLine(holder, lineWithField(holder, field, VALID[field]));
      expect(read.success, field).toBe(true);
      expect(fieldsHeldBy(holder, read.data)[field], field).toEqual(VALID[field]);
    }
  });

  it.each(HOLDERS)("$name refuses each of its new fields holding a wrong value", (holder) => {
    for (const field of holder.fields) {
      for (const wrong of WRONG_VALUES[field]) {
        expect(isReadWith(holder, field, wrong), `${field}: ${JSON.stringify(wrong)}`).toBe(false);
      }
    }
  });

  it.each(HOLDERS.filter((holder) => holder.fields.includes("gates")))(
    "$name takes as many gate names as the bound and refuses one more",
    (holder) => {
      const names = Array.from({ length: MAX_PASSED_GATES }, (_, place) => `gate-${place}`);
      expect(isReadWith(holder, "gates", names)).toBe(true);
      expect(isReadWith(holder, "gates", [...names, "one-more"])).toBe(false);
      expect(isReadWith(holder, "gates", [])).toBe(true);
    },
  );
});
