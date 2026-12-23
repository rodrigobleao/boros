import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { apply } from "../testing/walk.ts";
import { StreamCommandSchema } from "./commands.ts";
import { StreamEventSchema } from "./events.ts";
import { IntentSchema } from "./plan.ts";
import { ABSENT } from "./state.ts";

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `the gate tests refused ${index}`);

describe("a request that boros made for itself", () => {
  it("opens a stream whose first event says what the request rests on, word for word", () => {
    const evidence = ["broken stopped: attempts_exhausted.", "the gate tests refused work 4 times"];
    const turn = apply(ABSENT, { type: "OpenStream", intent: "Fix the gate.", evidence }, TEST_POLICY);
    expect(turn.events).toStrictEqual([{ type: "StreamOpened", intent: "Fix the gate.", evidence }]);
    expect(StreamEventSchema.parse(turn.events[0])).toStrictEqual(turn.events[0]);
    expect(turn.after).toMatchObject({ status: "queued", intent: "Fix the gate." });
  });

  it("is the only one that says so: a request that rests on nothing opens a stream that names nothing", () => {
    const turn = apply(ABSENT, { type: "OpenStream", intent: "Sell books." }, TEST_POLICY);
    expect(turn.events).toStrictEqual([{ type: "StreamOpened", intent: "Sell books." }]);
  });

  it("asks for something, like any request: an intent of one character at least and of no more than an intent holds", () => {
    const asked = (request: object) =>
      StreamCommandSchema.safeParse({ type: "OpenStream", ...request }).success;
    const longest = IntentSchema.maxLength ?? 0;
    expect(longest).toBeGreaterThan(0);
    expect(asked({ intent: "x".repeat(longest) })).toBe(true);
    expect(asked({ intent: "x".repeat(longest + 1) })).toBe(false);
    expect(asked({ intent: "" })).toBe(false);
    expect(asked({ evidence: ["a fact"] })).toBe(false);
    expect(asked({ intent: 7, evidence: ["a fact"] })).toBe(false);
  });

  it("rests on one line at least and on five at most, none of them empty or longer than a summary", () => {
    const asked = (evidence: string[]) =>
      StreamCommandSchema.safeParse({ type: "OpenStream", intent: "Fix the gate.", evidence }).success;
    expect(asked(lines(1))).toBe(true);
    expect(asked(lines(5))).toBe(true);
    expect(asked([])).toBe(false);
    expect(asked(lines(6))).toBe(false);
    expect(asked([""])).toBe(false);
    expect(asked(["x".repeat(500)])).toBe(true);
    expect(asked(["x".repeat(501)])).toBe(false);
  });
});
