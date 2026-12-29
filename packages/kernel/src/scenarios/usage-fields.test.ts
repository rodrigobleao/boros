import { describe, expect, it } from "vitest";
import { addUsage, RefusalReasonSchema, RunUsageSchema } from "../plan/run.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";

type NewField =
  | "commandsMs"
  | "notKnown"
  | "longestSilenceMs"
  | "toolOpenAtEnd"
  | "cacheWrite5mTokens"
  | "cacheWrite1hTokens"
  | "firstTurnCacheReadTokens"
  | "largestContextTokens"
  | "model"
  | "refusals";

const OLD_USAGE = {
  inputTokens: 2400,
  cacheWriteTokens: 300,
  cacheReadTokens: 4000,
  outputTokens: 450,
  costMicroUsd: 42000,
  durationMs: 64000,
  turns: 7,
};

const SEVEN_FIELDS = Object.keys(OLD_USAGE).sort();

const VALID: Readonly<Record<NewField, unknown>> = {
  commandsMs: 41000,
  notKnown: true,
  longestSilenceMs: 18000,
  toolOpenAtEnd: false,
  cacheWrite5mTokens: 200,
  cacheWrite1hTokens: 50,
  firstTurnCacheReadTokens: 1200,
  largestContextTokens: 9000,
  model: "model-large",
  refusals: { outside_workspace: 2, reads_only: 1, not_for_a_run: 3, denied_by_runtime: 4 },
};

const NEW_FIELDS: readonly NewField[] = [
  "commandsMs",
  "notKnown",
  "longestSilenceMs",
  "toolOpenAtEnd",
  "cacheWrite5mTokens",
  "cacheWrite1hTokens",
  "firstTurnCacheReadTokens",
  "largestContextTokens",
  "model",
  "refusals",
];

const NEW_FIELD_NAMES: ReadonlySet<string> = new Set(NEW_FIELDS);

const FULL_USAGE = { ...OLD_USAGE, ...VALID };

const NOT_COUNTS: readonly unknown[] = [-1, 0.5, 1.5, "3", null, true];

const WRONG_VALUES: Readonly<Record<NewField, readonly unknown[]>> = {
  commandsMs: NOT_COUNTS,
  notKnown: [false, "true", 1, null],
  longestSilenceMs: NOT_COUNTS,
  toolOpenAtEnd: ["true", 1, null],
  cacheWrite5mTokens: NOT_COUNTS,
  cacheWrite1hTokens: NOT_COUNTS,
  firstTurnCacheReadTokens: NOT_COUNTS,
  largestContextTokens: NOT_COUNTS,
  model: ["", "m".repeat(81), 42, null],
  refusals: [
    { said_no: 1 },
    { reads_only: 1, said_no: 1 },
    ...NOT_COUNTS.map((count) => ({ reads_only: count })),
    ...NOT_COUNTS.map((count) => ({ denied_by_runtime: count })),
    [1, 2],
    "reads_only",
    3,
    null,
  ],
};

function isUsageReadWith(field: NewField, written: unknown): boolean {
  return RunUsageSchema.safeParse({ ...OLD_USAGE, [field]: written }).success;
}

describe("what a run consumed, written before it could say more than its seven counts", () => {
  it("reads as known, with exactly its seven fields", () => {
    const read = RunUsageSchema.parse(OLD_USAGE);
    expect(read).toEqual(OLD_USAGE);
    expect(Object.keys(read).sort()).toEqual(SEVEN_FIELDS);
    expect(Object.keys(read).filter((key) => NEW_FIELD_NAMES.has(key))).toEqual([]);
  });

  it("reads with exactly its seven fields in an event and in a report that carry it", () => {
    const event = StreamEventSchema.parse({
      type: "RunSucceeded",
      step: 0,
      attempt: 1,
      usage: OLD_USAGE,
      summary: "Done.",
    });
    const report = StreamCommandSchema.parse({
      type: "ReportRun",
      ask: 1,
      outcome: { kind: "succeeded", summary: "Done." },
      usage: OLD_USAGE,
    });
    for (const read of [event, report]) {
      expect(Object.keys(Object(Object(read)["usage"])).sort()).toEqual(SEVEN_FIELDS);
    }
  });
});

describe("what a run consumed, saying more than its seven counts", () => {
  it.each(NEW_FIELDS)("reads back %s as written", (field) => {
    const written = VALID[field];
    const read = RunUsageSchema.parse({ ...OLD_USAGE, [field]: written });
    expect(Object(read)[field]).toEqual(written);
  });

  it.each(NEW_FIELDS)("refuses %s holding a wrong value", (field) => {
    for (const wrong of WRONG_VALUES[field]) {
      expect(isUsageReadWith(field, wrong), `${field}: ${JSON.stringify(wrong)}`).toBe(false);
    }
  });

  it("says counts that are not known as zero, with the time that was measured", () => {
    const unknown = {
      ...OLD_USAGE,
      inputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
    };
    const read = RunUsageSchema.parse({ ...unknown, costMicroUsd: 0, turns: 0, notKnown: true });
    expect(read.notKnown).toBe(true);
    expect(read.durationMs).toBe(OLD_USAGE.durationMs);
  });

  it.each(RefusalReasonSchema.options)("counts the refusals of the reason %s alone", (reason) => {
    const read = RunUsageSchema.parse({ ...OLD_USAGE, refusals: { [reason]: 2 } });
    expect(read.refusals).toEqual({ [reason]: 2 });
  });

  it("takes refusals with every reason left out, and keeps them from being changed", () => {
    expect(RunUsageSchema.parse({ ...OLD_USAGE, refusals: {} }).refusals).toEqual({});
    expect(
      Object.isFrozen(RunUsageSchema.parse({ ...OLD_USAGE, refusals: { reads_only: 1 } }).refusals),
    ).toBe(true);
  });

  it("parts of the cache write may add to less than the cache write", () => {
    const parts = { cacheWriteTokens: 300, cacheWrite5mTokens: 10, cacheWrite1hTokens: 20 };
    expect(RunUsageSchema.safeParse({ ...OLD_USAGE, ...parts }).success).toBe(true);
  });
});

describe("a sum of what runs consumed", () => {
  it("holds only the seven sums, whatever the usages it adds say", () => {
    const full = RunUsageSchema.parse(FULL_USAGE);
    const sum = addUsage(full, RunUsageSchema.parse({ ...OLD_USAGE, notKnown: true, model: "model-small" }));
    expect(sum).toEqual({
      inputTokens: 4800,
      cacheWriteTokens: 600,
      cacheReadTokens: 8000,
      outputTokens: 900,
      costMicroUsd: 84000,
      durationMs: 128000,
      turns: 14,
    });
    expect(Object.keys(sum).sort()).toEqual(SEVEN_FIELDS);
  });
});
