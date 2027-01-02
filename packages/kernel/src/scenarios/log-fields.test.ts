import { describe, expect, it } from "vitest";
import { MAX_PART_OF_BOROS_NAME_CHARS } from "../plan/part-of-boros.ts";
import { MAX_GATE_NAME_CHARS } from "../plan/plan.ts";
import { MAX_PASSED_GATES, MAX_TIMED_COMMANDS } from "../plan/run.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { MAX_STREAMS_ENTERED_WITH } from "../state/events-trunk.ts";
import { COMMANDS_WITH_NEW_FIELDS } from "../testing/commands-with-new-fields.ts";
import {
  EVENTS_WITH_NEW_FIELDS,
  FINDING_OF_LINE,
  type Holder,
  type Line,
  type NewField,
  VALID,
} from "../testing/lines-with-new-fields.ts";

const HOLDERS = [...EVENTS_WITH_NEW_FIELDS, ...COMMANDS_WITH_NEW_FIELDS];

const NEW_FIELDS: ReadonlySet<string> = new Set<NewField>([
  "base",
  "commit",
  "gates",
  "remote",
  "onto",
  "plannedOn",
  "corrects",
  "replaces",
  "policyHash",
  "borosCommit",
  "partOfBoros",
  "causeLiesIn",
  "newVersionRuns",
  "newVersion",
  "orderedToGoOn",
  "trunkUnder",
  "outsideCause",
  "changeRead",
  "enteredWith",
  "trunkMovedTo",
  "outsideTryBecause",
  "outsideTry",
  "times",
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
const NOT_PARTS_OF_BOROS: readonly unknown[] = [
  "no-comment",
  {},
  null,
  { kind: "work", name: "no-comment", paths: [] },
  { kind: "rule", name: "", paths: [] },
  { kind: "rule", name: "n".repeat(MAX_PART_OF_BOROS_NAME_CHARS + 1), paths: [] },
  { kind: "rule", name: "no-comment" },
  { kind: "rule", name: "no-comment", paths: [""] },
];
const NOT_NEW_VERSIONS: readonly unknown[] = [
  true,
  {},
  null,
  { borosCommit: VALID.borosCommit },
  { part: VALID.partOfBoros },
  ...NOT_COMMIT_IDS.map((borosCommit) => ({ borosCommit, part: VALID.partOfBoros })),
  ...NOT_PARTS_OF_BOROS.map((part) => ({ borosCommit: VALID.borosCommit, part })),
];
const NOT_WHYS_TRIED_NOW: readonly unknown[] = [
  "wait_over",
  {},
  null,
  { kind: "wait" },
  { kind: "gone_on_stream" },
  ...NOT_STREAM_IDS.map((stream) => ({ kind: "gone_on_stream", stream })),
];
const TIME = { gate: "tests", tookMs: 29_000, limitMs: 180_000 };
const NOT_WHOLE_NUMBERS: readonly unknown[] = [-1, 0.5, "29000", null];
const WRONG_VALUES: Readonly<Record<NewField, readonly unknown[]>> = {
  base: NOT_COMMIT_IDS,
  commit: NOT_COMMIT_IDS,
  onto: NOT_COMMIT_IDS,
  plannedOn: NOT_COMMIT_IDS,
  trunkUnder: NOT_COMMIT_IDS,
  corrects: NOT_STREAM_IDS,
  replaces: NOT_STREAM_IDS,
  policyHash: NOT_POLICY_HASHES,
  borosCommit: NOT_COMMIT_IDS,
  partOfBoros: NOT_PARTS_OF_BOROS,
  causeLiesIn: ["work", {}, null, ...NOT_PARTS_OF_BOROS.map((part) => ({ kind: "boros", part }))],
  remote: [false, "true", 1, null],
  newVersionRuns: [false, "true", 1, null],
  newVersion: NOT_NEW_VERSIONS,
  orderedToGoOn: [false, "true", 1, null],
  outsideCause: [
    "gate",
    {},
    null,
    { kind: "gate" },
    { kind: "gate", gate: "tests" },
    { kind: "gate", judgedBy: "checks" },
    { kind: "gate", gate: "tests", judgedBy: "entry" },
    ...NOT_GATE_NAMES.map((gate) => ({ kind: "gate", gate, judgedBy: "gates" })),
  ],
  changeRead: [
    "whole",
    {},
    null,
    { kind: "part" },
    { kind: "since_approval" },
    ...NOT_COMMIT_IDS.map((approved) => ({ kind: "since_approval", approved })),
  ],
  enteredWith: [[], "price-list", null, ...NOT_STREAM_IDS.map((name) => ["price-list", name])],
  trunkMovedTo: NOT_COMMIT_IDS,
  outsideTryBecause: NOT_WHYS_TRIED_NOW,
  outsideTry: [
    1,
    {},
    null,
    ...[0, -1, 1.5, "1", undefined].map((number) => ({ ...VALID.outsideTry, number })),
    ...["checks", undefined].map((asksAgain) => ({ ...VALID.outsideTry, asksAgain })),
    ...[undefined, ...NOT_WHYS_TRIED_NOW].map((because) => ({ ...VALID.outsideTry, because })),
  ],
  gates: [...NOT_GATE_NAMES.map((name) => ["tests", name]), "tests", [["tests"]]],
  times: [
    "tests",
    null,
    TIME,
    [null],
    [{ gate: "tests", tookMs: 29_000 }],
    [{ gate: "tests", limitMs: 180_000 }],
    [{ tookMs: 29_000, limitMs: 180_000 }],
    ...NOT_GATE_NAMES.map((gate) => [{ ...TIME, gate }]),
    ...NOT_WHOLE_NUMBERS.map((tookMs) => [TIME, { ...TIME, tookMs }]),
    ...NOT_WHOLE_NUMBERS.map((limitMs) => [TIME, { ...TIME, limitMs }]),
  ],
};

function lineWithField(holder: Holder, field: NewField, written: unknown): Line {
  const added = holder.inFinding
    ? { findings: [{ ...FINDING_OF_LINE, [field]: written }] }
    : { [field]: written };
  if (!holder.inOutcome) return { ...holder.line, ...added };
  return { ...holder.line, outcome: { ...Object(holder.line["outcome"]), ...added } };
}

function readLine(holder: Holder, line: Line) {
  return holder.read === "event" ? StreamEventSchema.safeParse(line) : StreamCommandSchema.safeParse(line);
}

function fieldsHeldBy(holder: Holder, read: unknown): Record<string, unknown> {
  const held = holder.inOutcome ? Object(Object(read)["outcome"]) : Object(read);
  return holder.inFinding ? Object(held.findings?.[0]) : held;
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
    const always = Object.keys(fieldsHeldBy(holder, holder.line));
    expect(held.filter((key) => NEW_FIELDS.has(key) && !always.includes(key))).toEqual([]);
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

  it.each(HOLDERS.filter((holder) => holder.fields.includes("enteredWith")))(
    "$name takes as many streams that it entered with as the bound and refuses one more",
    (holder) => {
      const names = Array.from({ length: MAX_STREAMS_ENTERED_WITH }, (_, place) => `stream-${place}`);
      expect(isReadWith(holder, "enteredWith", names)).toBe(true);
      expect(isReadWith(holder, "enteredWith", [...names, "one-more"])).toBe(false);
    },
  );

  it.each(HOLDERS.filter((holder) => holder.fields.includes("times")))(
    "$name takes the times of as many commands as the bound and refuses one more",
    (holder) => {
      const times = Array.from({ length: MAX_TIMED_COMMANDS }, () => TIME);
      expect(isReadWith(holder, "times", [])).toBe(true);
      expect(isReadWith(holder, "times", times.slice(1))).toBe(true);
      expect(isReadWith(holder, "times", times)).toBe(true);
      expect(isReadWith(holder, "times", [...times, TIME])).toBe(false);
    },
  );

  it.each(HOLDERS.filter((holder) => holder.fields.includes("times")))(
    "$name takes a command that took no time, and a limit of none",
    (holder) => {
      expect(isReadWith(holder, "times", [{ ...TIME, tookMs: 0, limitMs: 0 }])).toBe(true);
    },
  );
});
