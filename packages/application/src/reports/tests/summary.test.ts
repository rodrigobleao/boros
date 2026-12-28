import { CommitIdSchema, InstantSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { NO_REPLAN_POLICY, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, open, plan } from "../../testing/requests.ts";
import { summaryOf, WorkSummarySchema } from "../summary.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const at = (ms: number) => InstantSchema.parse(ms);
const BEGINNING = at(0);
const FAR_AWAY = at(1_000_000);
const FAR_FUTURE = at(1_000_000_000_000);
const DAY_MS = 86_400_000;
const UNREAD = { kind: "unread" };

async function historiesOf(app: TestApplication, ...names: string[]) {
  return Promise.all(names.map((name) => historyOf(app, id(name))));
}

describe("the summary of what boros did over a window", () => {
  it("is empty when there were no events", () => {
    expect(summaryOf([], BEGINNING, FAR_AWAY)).toMatchObject({
      window: { since: BEGINNING, until: FAR_AWAY },
      merged: [],
      stopped: [],
      aboveAutonomy: [],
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
      { stream: id("good"), intent: "Sell books", commit: app.world.trunk, trunk: UNREAD, at: at(5_000) },
    ]);
    expect(summary.stopped).toEqual([]);
  });

  it("says of a stream that reached the trunk with a change of no file that it changed nothing, and of others nothing", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    app.world.onChange = (stream) =>
      stream === id("empty") ? { paths: [], lines: 0 } : { paths: ["src/books.ts"], lines: 4 };
    await plan(app, id("empty"), oneStep);
    await plan(app, id("full"), oneStep);
    await runUntilIdle(app);

    const summary = summaryOf(await historiesOf(app, "empty", "full"), BEGINNING, FAR_AWAY);
    const commit = expect.any(String);
    expect(summary.merged).toEqual([
      {
        stream: id("empty"),
        intent: "Sell books",
        commit,
        changedNothing: true,
        trunk: UNREAD,
        at: at(5_000),
      },
      { stream: id("full"), intent: "Sell books", commit, trunk: UNREAD, at: at(5_000) },
    ]);
    // The summary is a document that the API answers: its schema reads back all of what it says.
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(summary))).merged).toEqual(summary.merged);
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

  it("says why a stream stopped, in its words: the sentence that it was parked with, passed on as it was written", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "no" });
    await plan(app, id("broken"), oneStep);
    await runUntilIdle(app);

    const summary = summaryOf(await historiesOf(app, "broken"), BEGINNING, FAR_AWAY);
    expect(summary.stopped).toMatchObject([
      { stream: id("broken"), intent: "Sell books", reason: "attempts_exhausted", at: at(5_000) },
    ]);
    expect(summary.stopped[0]).toMatchObject({ detail: "No try of the step passed.", gatePrinted: "no" });
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(summary))).stopped).toEqual(summary.stopped);
    expect(summary.aboveAutonomy).toEqual([]);
    expect(summaryOf(await historiesOf(app, "broken"), at(5_001), FAR_AWAY).stopped).toEqual([]);
  });

  it.each([
    ["its gate printed nothing", { kind: "failed", gate: "tests", detail: "" }],
    ["its runs gave up", undefined],
  ] as const)("says nothing of what a gate printed when %s", async (_why, refusal) => {
    const app = testApplication({ policy: NO_REPLAN_POLICY, clock: handClock(5_000) });
    if (refusal) app.world.onGates = () => refusal;
    else app.world.onRun = () => ({ kind: "failed", why: "It does not build." });
    await plan(app, id("broken"), oneStep);
    await runUntilIdle(app);

    const { stopped } = summaryOf(await historiesOf(app, "broken"), BEGINNING, FAR_AWAY);
    const detail = "No try of the step passed.";
    expect(stopped).toStrictEqual([
      { stream: id("broken"), intent: "Sell books", reason: "attempts_exhausted", detail, at: at(5_000) },
    ]);
    expect(WorkSummarySchema.shape.stopped.parse(stopped)).toStrictEqual(stopped);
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

  it("gives the assumptions of a new plan of what was left, as it gives the ones of the first plan", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const app = testApplication({ policy, clock: handClock(5_000) });
    app.world.onRun = (request) =>
      request.instructions === "Create the book model."
        ? { kind: "failed", why: "it does not build" }
        : { kind: "succeeded", summary: "done" };
    app.world.onReplan = () => ({
      steps: [{ title: "Add the table", instructions: "Create the table." }],
      assumptions: ["The table comes before the model."],
    });
    await plan(app, id("planned-again"), oneStep);
    await runUntilIdle(app);

    const [history] = await historiesOf(app, "planned-again");
    const replanned = history?.find((event) => event.body.type === "StreamReplanned");
    expect(summaryOf([history ?? []], BEGINNING, FAR_AWAY).assumptions).toEqual([
      {
        stream: id("planned-again"),
        intent: "Sell books",
        assumptions: ["The table comes before the model."],
        at: replanned?.meta.occurredAt,
      },
    ]);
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

  it("does not take for a check that changed its mind one whose refusal counted, though the next work passed", async () => {
    const refusal = { kind: "failed", gate: "tests", detail: "expected 2, got 3" } as const;
    const app = testApplication({ clock: handClock(5_000) });
    // The gates refuse the first work twice, so the refusal counts. They pass the work of the second run.
    app.world.onGates = () => (app.world.rounds.length <= 2 ? refusal : { kind: "passed" });
    await plan(app, id("fixed"), oneStep);
    await runUntilIdle(app);

    const kinds = (await historyOf(app, id("fixed"))).map((event) => event.body.type);
    expect(kinds.filter((kind) => kind.startsWith("Gates"))).toEqual([
      "GatesAskedAgain",
      "GatesFailed",
      "GatesPassed",
    ]);
    const summary = summaryOf(await historiesOf(app, "fixed"), BEGINNING, FAR_AWAY);
    expect(summary.merged).toHaveLength(1);
    expect(summary.checksThatChangedTheirMind).toEqual([]);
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
