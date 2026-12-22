import { CommitIdSchema, InstantSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { summaryOf } from "./summary.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, open, plan } from "./testing/requests.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const at = (ms: number) => InstantSchema.parse(ms);
const BEGINNING = at(0);
const FAR_AWAY = at(1_000_000);
const FAR_FUTURE = at(1_000_000_000_000);
const DAY_MS = 86_400_000;
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

async function historiesOf(app: TestApplication, ...names: string[]) {
  return Promise.all(names.map((name) => historyOf(app, id(name))));
}

describe("the summary of what boros did over a window", () => {
  it("is empty when there were no events", () => {
    expect(summaryOf([], BEGINNING, FAR_AWAY)).toMatchObject({
      window: { since: BEGINNING, until: FAR_AWAY },
      merged: [],
      stopped: [],
      waiting: [],
      assumptions: [],
      checksThatChangedTheirMind: [],
      consumed: { sessions: 0 },
    });
  });

  it("names a stream that reached the trunk, with its intent and its commit", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    await plan(app, id("good"), oneStep);
    await runUntilIdle(app);

    const summary = summaryOf(await historiesOf(app, "good"), BEGINNING, FAR_AWAY);
    expect(summary.merged).toEqual([
      { stream: id("good"), intent: "Sell books", commit: app.world.trunk, at: at(5_000) },
    ]);
    expect(summary.stopped).toEqual([]);
  });

  it("leaves out a stream that reached the trunk before the window, and counts only what is inside", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    await plan(app, id("old"), oneStep);
    await runUntilIdle(app);
    clock.advance(DAY_MS);
    await plan(app, id("recent"), oneStep);
    await runUntilIdle(app);
    const histories = await historiesOf(app, "old", "recent");

    const summary = summaryOf(histories, at(1_000 + DAY_MS), FAR_FUTURE);
    expect(summary.merged.map((entry) => entry.stream)).toEqual([id("recent")]);
    expect(summary.consumed.sessions).toBe(1);
    expect(summary.consumed.usage.costMicroUsd).toBe(10_000);
    expect(summaryOf(histories, BEGINNING, FAR_FUTURE).consumed.sessions).toBe(2);
  });

  it("includes an event at either edge of the window and none a millisecond outside", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    await plan(app, id("good"), oneStep);
    await runUntilIdle(app);
    const histories = await historiesOf(app, "good");

    expect(summaryOf(histories, at(5_000), at(5_000)).merged).toHaveLength(1);
    expect(summaryOf(histories, at(5_001), FAR_AWAY).merged).toHaveLength(0);
    expect(summaryOf(histories, BEGINNING, at(4_999)).merged).toHaveLength(0);
  });

  it("says why a stream stopped, in its words", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "no" });
    await plan(app, id("broken"), oneStep);
    await runUntilIdle(app);

    const summary = summaryOf(await historiesOf(app, "broken"), BEGINNING, FAR_AWAY);
    expect(summary.stopped).toMatchObject([
      { stream: id("broken"), intent: "Sell books", reason: "attempts_exhausted", at: at(5_000) },
    ]);
    expect(summary.stopped[0]?.detail).not.toBe("");
    expect(summary.waiting).toEqual([]);
    expect(summaryOf(await historiesOf(app, "broken"), at(5_001), FAR_AWAY).stopped).toEqual([]);
  });

  it("shows a change that waits for authorization apart from the streams that stopped, even from before the window", async () => {
    const app = testApplication({ policy: withReviewer, clock: handClock(5_000) });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(app, id("held"), oneStep);
    await runUntilIdle(app);
    const histories = await historiesOf(app, "held");

    expect(summaryOf(histories, BEGINNING, FAR_AWAY).stopped).toEqual([]);
    const summary = summaryOf(histories, at(9_000), FAR_AWAY);
    expect(summary.stopped).toEqual([]);
    expect(summary.waiting).toHaveLength(1);
    const [waiting] = summary.waiting;
    const head = histories[0]?.findLast((event) => event.body.type === "ChangeAssessed");
    expect(waiting).toMatchObject({ stream: id("held"), intent: "Sell books", since: at(5_000) });
    expect(waiting?.head).toBe(head?.body.type === "ChangeAssessed" ? head.body.head : undefined);
    expect(waiting?.detail).not.toBe("");
  });

  it("names every check that refused before the same work passed, when the gates are asked more than once", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 2 } });
    const app = testApplication({ policy, clock: handClock(5_000) });
    const answers = ["tests", "lint"];
    app.world.onGates = () => {
      const gate = answers.shift();
      return gate === undefined ? { kind: "passed" } : { kind: "failed", gate, detail: "flaky" };
    };
    await plan(app, id("flaky"), oneStep);
    await runUntilIdle(app);

    const summary = summaryOf(await historiesOf(app, "flaky"), BEGINNING, FAR_AWAY);
    expect(summary.checksThatChangedTheirMind).toEqual([
      { gate: "tests", times: 1, streams: [id("flaky")] },
      { gate: "lint", times: 1, streams: [id("flaky")] },
    ]);
  });

  it("gives the assumptions of a plan word for word", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    app.world.onPlan = () => ({
      steps: [{ title: "Add the model", instructions: "Create the book model." }],
      assumptions: ["Prices are in cents.", "Nobody sells a book twice."],
    });
    await open(app, id("planned"));
    await plan(app, id("given"), oneStep);
    await runUntilIdle(app);
    const histories = await historiesOf(app, "planned", "given");

    expect(summaryOf(histories, BEGINNING, FAR_AWAY).assumptions).toEqual([
      {
        stream: id("planned"),
        intent: "Sell books",
        assumptions: ["Prices are in cents.", "Nobody sells a book twice."],
        at: at(5_000),
      },
    ]);
    expect(summaryOf(histories, at(5_001), FAR_AWAY).assumptions).toEqual([]);
  });

  it("gives nothing for a plan that took nothing for granted", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    app.world.onPlan = () => ({
      steps: [{ title: "Add the model", instructions: "Create the book model." }],
      assumptions: [],
    });
    await open(app, id("plain"));
    await runUntilIdle(app);

    expect(summaryOf(await historiesOf(app, "plain"), BEGINNING, FAR_AWAY).assumptions).toEqual([]);
  });

  it("names the check that refused once and passed when asked again, and not one whose refusal repeated", async () => {
    const refusal = { kind: "failed", gate: "tests", detail: "Hook timed out." } as const;
    const once = testApplication({ clock: handClock(5_000) });
    once.world.onGates = () => (once.world.rounds.length === 1 ? refusal : { kind: "passed" });
    await plan(once, id("flaky"), oneStep);
    await runUntilIdle(once);

    const summary = summaryOf(await historiesOf(once, "flaky"), BEGINNING, FAR_AWAY);
    expect(summary.checksThatChangedTheirMind).toEqual([{ gate: "tests", times: 1, streams: [id("flaky")] }]);
    expect(
      summaryOf(await historiesOf(once, "flaky"), at(5_001), FAR_AWAY).checksThatChangedTheirMind,
    ).toEqual([]);

    const repeated = testApplication({ clock: handClock(5_000) });
    repeated.world.onGates = () => refusal;
    await plan(repeated, id("broken"), oneStep);
    await runUntilIdle(repeated);
    const kinds = (await historyOf(repeated, id("broken"))).map((event) => event.body.type);
    expect(kinds).toContain("GatesAskedAgain");
    expect(
      summaryOf(await historiesOf(repeated, "broken"), BEGINNING, FAR_AWAY).checksThatChangedTheirMind,
    ).toEqual([]);
  });

  it("lists each part in time order", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    await plan(app, id("first"), oneStep);
    await runUntilIdle(app);
    clock.advance(10);
    await plan(app, id("second"), oneStep);
    await runUntilIdle(app);

    const histories = await historiesOf(app, "second", "first");
    expect(summaryOf(histories, BEGINNING, FAR_AWAY).merged.map((entry) => entry.stream)).toEqual([
      id("first"),
      id("second"),
    ]);
    expect(
      CommitIdSchema.safeParse(summaryOf(histories, BEGINNING, FAR_AWAY).merged[0]?.commit).success,
    ).toBe(true);
  });
});
