import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, streamBudgetMicroUsd } from "../policy/policy.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { isGivenEveryRungAnew } from "../testing/rungs-anew.ts";
import { apply, type Turn, walk } from "../testing/walk.ts";
import { type StreamCommand, StreamCommandSchema } from "./commands.ts";
import { StreamEventSchema } from "./events.ts";
import { FeedbackSchema, NO_USAGE } from "./run.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 250, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const WHY = "the run passed its time limit";

function mostRunsPastTheLimit(command: StreamCommand): StreamCommand {
  if (command.type !== "ReportRun") return command;
  const { inputTokens: turn } = command.usage;
  if (turn % 5 < 2) return command;
  const commandsMs = [undefined, 80, 80, 20][turn % 4];
  const usage = { ...command.usage, turns: 1, durationMs: 100 };
  return {
    ...command,
    outcome: { kind: "past_limit", why: WHY },
    usage: commandsMs === undefined ? usage : { ...usage, commandsMs },
  };
}

type Followed = {
  readonly turn: Turn;
  readonly earlierPastTheLimit: number;
  readonly handedToTheRescueSince: boolean;
};

function followRunsPastTheLimit(turns: readonly Turn[]): Followed[] {
  let pastTheLimit = 0;
  let handedToTheRescueSince = false;
  return turns.map((turn) => {
    const followed = { turn, earlierPastTheLimit: pastTheLimit, handedToTheRescueSince };
    for (const event of turn.events) {
      if (event.type === "StepSealed" || isGivenEveryRungAnew(turn, event)) pastTheLimit = 0;
      if (event.type === "RunPastLimit") {
        pastTheLimit += 1;
        handedToTheRescueSince = false;
      }
      if (event.type === "StepRetryGranted" && event.rescue) handedToTheRescueSince = true;
    }
    return followed;
  });
}

async function eachTurnOfTheWalks(judge: (followed: Followed, limits: Policy) => void): Promise<void> {
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      const turns = walk(steps, limits, picks, true, mostRunsPastTheLimit);
      for (const followed of followRunsPastTheLimit(turns)) judge(followed, limits);
    }),
    SAME_WALKS_EVERY_TIME,
  );
}

type WhatFollows = "goes on" | "new plan" | "rescue" | "parked for its budget" | "parked for its attempts";

function whatFollowsRunPastTheLimit(
  { turn: { before, command }, earlierPastTheLimit }: Followed,
  limits: Policy,
): WhatFollows | undefined {
  if (before.status !== "running" || command.type !== "ReportRun") return undefined;
  const { commandsMs = 0, durationMs, costMicroUsd } = command.usage;
  const goesOn = earlierPastTheLimit === 0 && commandsMs > durationMs - commandsMs;
  const canBePlannedAgain = !before.allSealed && before.replans < limits.replan.times;
  const wasHandedOver = before.rescued || before.contender !== undefined;
  const canBeRescued = before.allSealed && limits.routes.rescue !== undefined && !wasHandedOver;
  if (!goesOn && !canBePlannedAgain && !canBeRescued) return "parked for its attempts";
  if (before.spentMicroUsd + costMicroUsd >= streamBudgetMicroUsd(limits)) return "parked for its budget";
  if (goesOn) return "goes on";
  return canBePlannedAgain ? "new plan" : "rescue";
}

function eventOf(what: WhatFollows, { before }: Turn): object {
  const { step, attempt } = before.status === "running" ? before : { step: 0, attempt: 0 };
  switch (what) {
    case "goes on":
      return { type: "StepRetryGranted", step, attempt, rescue: false, clean: false, newSession: false };
    case "new plan":
      return { type: "ReplanningStarted", step };
    case "rescue":
      return { type: "StepRetryGranted", step, attempt: attempt + 1, rescue: true, clean: false };
    case "parked for its budget":
      return { type: "StreamParked", reason: "budget_exhausted" };
    case "parked for its attempts":
      return { type: "StreamParked", reason: "attempts_exhausted", detail: WHY };
  }
}

describe("runs past their time limit, whatever is asked of the stream and in whatever order", () => {
  it("are followed by what the time and the earlier runs of the step say, each way reached", async () => {
    const reached = new Set<WhatFollows>();
    await eachTurnOfTheWalks((followed, limits) => {
      const { turn } = followed;
      if (turn.events[0]?.type !== "RunPastLimit" || turn.events[0].why !== WHY) return;
      const what = whatFollowsRunPastTheLimit(followed, limits);
      if (what === undefined) throw new Error("A run past its limit was reported to a stream with no run.");
      expect(turn.events).toHaveLength(2);
      expect(turn.events[1]).toMatchObject(eventOf(what, turn));
      reached.add(what);
    });
    expect([...reached].sort()).toEqual([
      "goes on",
      "new plan",
      "parked for its attempts",
      "parked for its budget",
      "rescue",
    ]);
  });

  it("give no step a third run after two, but the rescue of a change whose steps are all sealed", async () => {
    let rescues = 0;
    await eachTurnOfTheWalks(({ turn, earlierPastTheLimit, handedToTheRescueSince }) => {
      const { before, events } = turn;
      if (events[0]?.type !== "RunStarted" || earlierPastTheLimit < 2) return;
      expect(before).toMatchObject({ status: "ready", allSealed: true, rescued: true });
      expect(handedToTheRescueSince).toBe(true);
      expect(earlierPastTheLimit).toBe(2);
      rescues += 1;
    });
    expect(rescues).toBeGreaterThan(0);
  });

  it("keep the attempt number in the run that goes on, and the session that the last one left", async () => {
    let runs = 0;
    await eachTurnOfTheWalks(({ turn }, limits) => {
      const { before, events, after } = turn;
      const [first, granted] = events;
      if (first?.type !== "RunPastLimit" || granted?.type !== "StepRetryGranted" || granted.rescue) return;
      const { attempt, session = "session" in before ? before.session : undefined } = first;
      const next = apply(after, { type: "StartWork" }, limits).after;
      expect(next).toMatchObject({ status: "running", attempt, startsClean: false, interrupted: false });
      expect("session" in next && next.session).toBe(session);
      runs += 1;
    });
    expect(runs).toBeGreaterThan(0);
  });
});

describe("the walk", () => {
  it("reaches a run past its limit with its time in commands, in the model and not known", async () => {
    const reached = new Set<string>();
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { events } of walk(steps, limits, picks, true)) {
          for (const event of events) if (event.type === "RunPastLimit") reached.add(event.timeWentTo);
        }
      }),
      SAME_WALKS_EVERY_TIME,
    );
    expect([...reached].sort()).toEqual(["commands", "model", "not_known"]);
  });
});

const usage = NO_USAGE;
const HOLDERS = [
  {
    holder: "the report",
    schema: StreamCommandSchema,
    line: (said: object) => ({
      type: "ReportRun",
      ask: 1,
      usage,
      outcome: { kind: "past_limit", why: WHY, ...said },
    }),
  },
  {
    holder: "the event",
    schema: StreamEventSchema,
    line: (said: object) => ({
      type: "RunPastLimit",
      step: 0,
      attempt: 1,
      usage,
      why: WHY,
      timeWentTo: "model",
      ...said,
    }),
  },
  {
    holder: "the feedback",
    schema: FeedbackSchema,
    line: (said: object) => ({ kind: "past_limit", why: WHY, timeWentTo: "model", ...said }),
  },
];

describe("what is said of a run past its limit", () => {
  it.each(HOLDERS)("says in $holder as much as a run that failed may, and no more", ({ schema, line }) => {
    expect(schema.safeParse(line({ why: "x".repeat(500) })).success).toBe(true);
    expect(schema.safeParse(line({ why: "x".repeat(501) })).success).toBe(false);
    expect(schema.safeParse(line({ why: undefined })).success).toBe(false);
  });

  it.each(HOLDERS.slice(1))("names in $holder where its time went, in one of three words", (each) => {
    const { schema, line } = each;
    for (const timeWentTo of ["commands", "model", "not_known"]) {
      expect(schema.safeParse(line({ timeWentTo })).success, timeWentTo).toBe(true);
    }
    expect(schema.safeParse(line({ timeWentTo: "waiting" })).success).toBe(false);
    expect(schema.safeParse(line({ timeWentTo: undefined })).success).toBe(false);
  });
});
