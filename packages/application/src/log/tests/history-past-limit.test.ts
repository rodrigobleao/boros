import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { failed, historyOfBodies, refused, steps } from "../../testing/stored.ts";
import { failedAttempts, refusalsOf } from "../history.ts";

const started = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake", model: "the-own" } };
const succeeded = { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." };
const pastLimit = { ...failed, type: "RunPastLimit", timeWentTo: "commands" };
const replanned = { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE };

const eventsOf = (...bodies: readonly unknown[]) =>
  historyOfBodies(
    "stream-1",
    bodies.map((body, index): [number, unknown] => [index + 1, body]),
  );

const by = "fake/the-own";
const attemptPastLimit = { attempt: 1, by, stopped: { kind: "past_limit", timeWentTo: "commands" } };

describe("the list of what was tried at a step", () => {
  it("holds a run that passed its time limit, with where its time went, before what the checks refused after it", () => {
    const attempts = failedAttempts(eventsOf(started, pastLimit, started, succeeded, refused("tests")), 0);
    expect(attempts).toEqual([
      attemptPastLimit,
      { attempt: 1, by, stopped: { kind: "gate_failed", gate: "tests", detail: "no" } },
    ]);
    expect(refusalsOf(attempts)).toEqual([{ gate: "tests", detail: "no" }]);
  });

  it("holds no run of another step", () => {
    const ofNextStep = { ...pastLimit, step: 1 };
    expect(failedAttempts(eventsOf(started, pastLimit, { ...started, step: 1 }, ofNextStep), 0)).toEqual([
      attemptPastLimit,
    ]);
  });

  it("starts over at a new plan, because the step at the same place is another one from then on", () => {
    expect(failedAttempts(eventsOf(started, pastLimit, replanned, started, failed), 0)).toEqual([
      { attempt: 1, by, stopped: { kind: "run_failed", why: "It gave up." } },
    ]);
  });
});
