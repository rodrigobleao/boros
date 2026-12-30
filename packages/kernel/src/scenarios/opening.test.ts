import { describe, expect, it } from "vitest";
import { OwnRequestSchema, PlanSchema, TARGET_OWN_REQUEST_CHARS } from "../plan/plan.ts";
import { TierSchema } from "../plan/risk.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { ABSENT } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { FORECAST_OF_TEST_POLICY } from "../testing/telling.ts";
import { apply } from "../testing/walk.ts";

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `the gate tests refused ${index}`);

const steps = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

describe("a request that says up to which tier its change enters the trunk by itself", () => {
  it.each(TierSchema.options)(
    "opens a stream whose first event says %s, planned by boros or not",
    (autonomy) => {
      const asked = apply(ABSENT, { type: "OpenStream", intent: "Sell books.", autonomy }, TEST_POLICY);
      expect(asked.events).toStrictEqual([{ type: "StreamOpened", intent: "Sell books.", autonomy }]);
      const brought = { type: "PlanStream", intent: "Sell books.", plan: steps, autonomy } as const;
      const planned = apply(ABSENT, brought, TEST_POLICY);
      expect(planned.events).toStrictEqual([
        {
          type: "StreamPlanned",
          intent: "Sell books.",
          plan: steps,
          autonomy,
          forecast: FORECAST_OF_TEST_POLICY,
        },
      ]);
      for (const event of [...asked.events, ...planned.events]) {
        expect(StreamEventSchema.parse(event)).toStrictEqual(event);
      }
    },
  );

  it("names none when the request names none, and then no event says one", () => {
    const brought = { type: "PlanStream", intent: "Sell books.", plan: steps } as const;
    expect(apply(ABSENT, brought, TEST_POLICY).events).toStrictEqual([
      { type: "StreamPlanned", intent: "Sell books.", plan: steps, forecast: FORECAST_OF_TEST_POLICY },
    ]);
    const unnamed = { type: "OpenStream", intent: "Sell books.", autonomy: undefined } as const;
    expect(apply(ABSENT, unnamed, TEST_POLICY).events).toStrictEqual([
      { type: "StreamOpened", intent: "Sell books." },
    ]);
  });

  it("is read whole as a command, with its steps or without: nothing that it says is left out", () => {
    const brought = { type: "PlanStream", intent: "Sell books.", plan: steps, autonomy: "T1" };
    expect(StreamCommandSchema.parse(brought)).toStrictEqual(brought);
    const asked = { type: "OpenStream", intent: "Sell books.", evidence: ["a fact"], autonomy: "T1" };
    expect(StreamCommandSchema.parse(asked)).toStrictEqual(asked);
  });

  it("names a tier that there is, in the command and in the event, or is refused", () => {
    for (const type of ["OpenStream", "PlanStream"]) {
      const asked = (autonomy: unknown) =>
        StreamCommandSchema.safeParse({ type, intent: "Sell books.", plan: steps, autonomy }).success;
      expect(asked("T3")).toBe(true);
      expect(asked("T4")).toBe(false);
      expect(asked(3)).toBe(false);
    }
    for (const type of ["StreamOpened", "StreamPlanned"]) {
      const recorded = (autonomy: unknown) =>
        StreamEventSchema.safeParse({ type, intent: "Sell books.", plan: steps, autonomy }).success;
      expect(recorded("T0")).toBe(true);
      expect(recorded("t0")).toBe(false);
    }
  });
});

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

  it("holds the longest issue of GitHub with twice as much again of comments", () => {
    const LONGEST_TITLE_CHARS = 256;
    const LONGEST_TEXT_CHARS = 65_536;
    const issue = LONGEST_TITLE_CHARS + LONGEST_TEXT_CHARS;
    const intent = "x".repeat(issue + 2 * LONGEST_TEXT_CHARS);
    const [opened] = apply(ABSENT, { type: "OpenStream", intent }, TEST_POLICY).events;
    expect(StreamEventSchema.parse(opened)).toEqual({ type: "StreamOpened", intent });
  });

  it("has a shorter limit when boros asks it of itself, far past what it aims at, and one character at least", () => {
    const isTaken = (request: string) => OwnRequestSchema.safeParse(request).success;
    expect(TARGET_OWN_REQUEST_CHARS).toBe(2_000);
    expect(isTaken("x".repeat(TARGET_OWN_REQUEST_CHARS + 1))).toBe(true);
    expect(isTaken("x".repeat(8_000))).toBe(true);
    expect(isTaken("x".repeat(8_001))).toBe(false);
    expect(isTaken("")).toBe(false);
  });

  it("asks for something, like any request: an intent of one character at least and of no more than an intent holds", () => {
    const asked = (request: object) =>
      StreamCommandSchema.safeParse({ type: "OpenStream", ...request }).success;
    expect(asked({ intent: "x".repeat(200_000) })).toBe(true);
    expect(asked({ intent: "x".repeat(200_001) })).toBe(false);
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
