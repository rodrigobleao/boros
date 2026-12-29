import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  approved,
  ONE_STEP,
  passedHere,
  planned,
  ran,
  rebasedAs,
  refusedByGate,
  reviewing,
  start,
  told,
} from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";
import { StreamCommandSchema } from "../commands.ts";
import { StreamEventSchema } from "../events.ts";

const trunkUnder = commitNumber(77);
const report = (outcome: object, ask = 0) => ({ type: "ReportGates", ask, outcome });
const refused = report({ kind: "failed", gate: "verify", detail: "1 failed", trunkUnder });
const passed = report({ kind: "passed", trunkUnder });

const ROUNDS = [
  {
    purpose: "step",
    judged: told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran, passedHere).after,
  },
  {
    purpose: "integration",
    judged: told(TEST_POLICY, reviewing(), approved, rebasedAs(commitNumber(9)), passedHere).after,
  },
] as const;

describe.each(ROUNDS)(
  "the commit of the trunk under what was judged for the $purpose",
  ({ purpose, judged }) => {
    it("is kept with the pass", () => {
      expect(told(TEST_POLICY, judged, passed).events[0]).toStrictEqual({
        type: "GatesPassed",
        purpose,
        trunkUnder,
      });
    });

    it("is kept with a refusal that is asked again and with one that counts, and is no part of what the next run answers", () => {
      const kept = { purpose, gate: "verify", detail: "1 failed", trunkUnder };
      const doubted = told(TEST_POLICY, judged, refused);
      expect(doubted.events).toStrictEqual([{ type: "GatesAskedAgain", ...kept }]);
      const counted = told(TEST_POLICY, doubted.after, passedHere, refused);
      expect(counted.events[0]).toStrictEqual({ type: "GatesFailed", ...kept });
      expect(JSON.stringify(counted.after)).not.toContain(trunkUnder);
    });

    it("is left out when the report does not say it, as for the gates of this machine", () => {
      const [event] = told(TEST_POLICY, judged, refusedByGate).events;
      expect(event).not.toHaveProperty("trunkUnder");
    });
  },
);

describe("a line that says on which commit of the trunk a refusal was judged", () => {
  const refusal = { gate: "verify", detail: "1 failed" };
  it.each([
    { line: { type: "GatesFailed", purpose: "step", ...refusal }, schema: StreamEventSchema },
    { line: { type: "GatesAskedAgain", purpose: "step", ...refusal }, schema: StreamEventSchema },
  ])("reads $line.type with it, without it, and with nothing that is no commit", ({ line, schema }) => {
    expect(schema.parse(line)).toStrictEqual(line);
    expect(schema.parse({ ...line, trunkUnder })).toStrictEqual({ ...line, trunkUnder });
    expect(schema.safeParse({ ...line, trunkUnder: "main" }).success).toBe(false);
  });

  it("reads the report of a refusal in the same way", () => {
    const told = report({ kind: "failed", ...refusal, trunkUnder }, 1);
    expect(StreamCommandSchema.parse(told)).toStrictEqual(told);
    const wrong = report({ kind: "failed", ...refusal, trunkUnder: "main" }, 1);
    expect(StreamCommandSchema.safeParse(wrong).success).toBe(false);
  });
});
