import { testApplication } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { overview } from "../../commands/commands.ts";
import { listed, USAGE } from "../../testing/stored-events.ts";

const ROUTE = { runtime: "fake" };
const REFUSED = { gate: "tests", detail: "src/b.ts:2 is wrong" };
const WHY = "The shop keeps no price to export.";
const STEPS = [
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books." },
];
const RUN = { step: 0, attempt: 1 };
const round = [
  { type: "RunStarted", ...RUN, route: ROUTE },
  { type: "RunSucceeded", ...RUN, usage: USAGE, summary: "Done." },
  { type: "GatesFailed", purpose: "step", ...REFUSED },
];
const roundThatGaveUp = [round[0], { type: "RunFailed", ...RUN, usage: USAGE, why: "It gave up." }];
const askedAfter = (feedback: object) => ({
  type: "AnalystAskedAtLadderEnd",
  step: 0,
  feedback,
  route: ROUTE,
});
const asked = askedAfter({ kind: "gate_failed", ...REFUSED });
const upToTheQuestion = [
  { type: "StreamPlanned", intent: "Sell books.", plan: STEPS, usage: USAGE },
  ...round,
  asked,
];
const saidStop = (why = WHY) => ({ type: "AnalystSaidStopAtLadderEnd", why, usage: USAGE });
const saidGoOn = { type: "AnalystSaidGoOnAtLadderEnd", why: "One line is left.", usage: USAGE };
const parked = (detail: string, reason = "attempts_exhausted") => ({ type: "StreamParked", reason, detail });

async function lineOfBooksAfter(...bodies: readonly unknown[]): Promise<string> {
  const app = testApplication({});
  await app.store.transaction((tx) => tx.append(listed([...upToTheQuestion, ...bodies])));
  const lines = await overview(app);
  expect(lines).toHaveLength(1);
  return lines.join("\n").replace(/ {2}\(\d+ sessions, [^)]*\)/, "");
}

describe("a stream whose step used every try, on its line of the overview", () => {
  it("is said to have its analyst asked for that, and not for its forecast, and until when it waits", async () => {
    const until = Date.UTC(2023, 10, 15, 8, 30);
    const putOff = { type: "AnalystPostponed", runtime: "fake", until, why: "Out of quota.", usage: USAGE };
    expect(await lineOfBooksAfter()).toBe(
      "books  asking the analyst, as its step used every try, step 1 of 2",
    );
    expect(await lineOfBooksAfter(putOff)).toBe(
      "books  asking the analyst, as its step used every try, step 1 of 2, waiting for fake until 2023-11-15T08:30:00.000Z: Out of quota.",
    );
  });

  it("has the answer that gave the step its attempts anew, with why", async () => {
    expect(await lineOfBooksAfter(saidGoOn)).toBe(
      "books  ready, step 1 of 2, attempt 1  its analyst gave the step its attempts anew: One line is left.",
    );
  });

  it("has the reason of a stop once, where the line says why the stream is parked, before what the gate printed", async () => {
    expect(await lineOfBooksAfter(saidStop(), parked(WHY))).toBe(
      `books  parked: attempts_exhausted. ${WHY} It reported: src/b.ts:2 is wrong  its analyst stopped the stream for a person`,
    );
  });

  it("has the reason of a stop beside the answer once the stream is parked for another one", async () => {
    expect(await lineOfBooksAfter(saidStop(), parked(WHY), parked("Dropped.", "cancelled"))).toBe(
      `books  parked: cancelled. Dropped.  its analyst stopped the stream for a person: ${WHY}`,
    );
  });

  it("has the reason of an earlier stop beside it when the stream ended there again and no analyst could be had", async () => {
    const gaveUp = askedAfter({ kind: "run_failed", why: "It gave up." });
    const again = [{ type: "StreamResumed" }, ...roundThatGaveUp, gaveUp, parked("It gave up.")];
    expect(await lineOfBooksAfter(saidStop(), parked(WHY), ...again)).toBe(
      `books  parked: attempts_exhausted. It gave up.  its analyst stopped the stream for a person: ${WHY}`,
    );
  });

  it("has the words of a new plan that the analyst asked for", async () => {
    const saidReplan = { type: "AnalystSaidReplan", why: "It is two steps.", usage: USAGE };
    const feedback = {
      kind: "asked_by_analyst",
      why: saidReplan.why,
      ladderEndedOn: { kind: "gate_failed", ...REFUSED },
    };
    const replanning = { type: "ReplanningStarted", step: 0, feedback, route: ROUTE };
    expect(await lineOfBooksAfter(saidReplan, replanning)).toBe(
      "books  planning again from step 1 of 2  its analyst had the rest planned again: It is two steps.",
    );
  });
});
