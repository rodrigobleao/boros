import { describe, expect, it } from "vitest";
import { MAX_STEPS } from "../plan/plan.ts";
import { FeedbackSchema, WritingStepsSchema } from "../plan/run.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";

const REFUSAL = { gate: "mutation", detail: "src/model.ts:12: survived" };
const failed = { type: "GatesFailed", purpose: "change", ...REFUSAL };
const FULL = Array.from({ length: MAX_STEPS }, (_, step) => step);

const HOLDERS = [
  {
    name: "a refusal in the log",
    read: (steps: object) => StreamEventSchema.safeParse({ ...failed, ...steps }).data,
  },
  {
    name: "the report of a refusal",
    read: (steps: object) => {
      const outcome = { kind: "failed", ...REFUSAL, ...steps };
      const read = StreamCommandSchema.safeParse({ type: "ReportGates", ask: 1, outcome }).data;
      return read?.type === "ReportGates" ? read.outcome : undefined;
    },
  },
  ...["change_refused", "broken_after_rebase"].map((kind) => ({
    name: `the feedback ${kind}`,
    read: (steps: object) => FeedbackSchema.safeParse({ kind, ...REFUSAL, ...steps }).data,
  })),
];

describe.each(HOLDERS)("the steps that wrote the refused lines, in $name", ({ read }) => {
  it.each([[[0]], [[0, 2]], [[3, 7, 19]], [FULL]])("are read as written: %j", (writtenBySteps) => {
    expect(read({ writtenBySteps })).toMatchObject({ ...REFUSAL, writtenBySteps });
  });

  it("are left out when none is known, as in every refusal written before", () => {
    const written = read({});
    expect(written).toMatchObject(REFUSAL);
    expect(written).not.toHaveProperty("writtenBySteps");
  });

  it.each([
    [[]],
    [[1, 0]],
    [[0, 2, 1]],
    [[1, 1]],
    [[-1]],
    [[0.5]],
    [["0"]],
    [0],
    [null],
    [[...FULL, MAX_STEPS]],
  ])(
    "are refused when they are not step indexes in order, each once and no more than a plan has: %j",
    (writtenBySteps) => {
      expect(read({ writtenBySteps })).toBeUndefined();
    },
  );
});

it.each([[[1, 0]], [[1, 1]]])("steps that are refused for their order say so: %j", (steps) => {
  const said = WritingStepsSchema.safeParse(steps).error?.issues.map(({ message }) => message);
  expect(said).toStrictEqual(["the steps are not in order, each once"]);
});
