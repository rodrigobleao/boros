import { InstantSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { summaryOf, WorkSummarySchema } from "./summary.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, tell } from "./testing/requests.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const at = (ms: number) => InstantSchema.parse(ms);
const BEGINNING = at(0);
const FAR_AWAY = at(1_000_000);
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

async function historiesOf(app: TestApplication, ...names: string[]) {
  return Promise.all(names.map((name) => historyOf(app, id(name))));
}

describe("what the summary says of a stream that is parked", () => {
  it("shows a change that ended above what its request lets in apart from the streams that stopped, in the window it ended in and in no later one", async () => {
    const app = testApplication({ policy: withReviewer, clock: handClock(5_000) });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(app, id("held"), oneStep);
    await runUntilIdle(app);
    const histories = await historiesOf(app, "held");

    const summary = summaryOf(histories, at(5_000), at(5_000));
    expect(summary.stopped).toEqual([]);
    const head = histories[0]?.findLast((event) => event.body.type === "ChangeAssessed");
    expect(summary.aboveAutonomy).toEqual([
      {
        stream: id("held"),
        intent: "Sell books",
        head: head?.body.type === "ChangeAssessed" ? head.body.head : undefined,
        tier: "T3",
        detail:
          "The change is T3, above the T2 that this request lets into the trunk by itself. .env.production is T3. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
        at: at(5_000),
      },
    ]);
    expect(WorkSummarySchema.parse(summary).aboveAutonomy).toStrictEqual(summary.aboveAutonomy);
    // It is over, like any parked stream: a later summary reminds nobody of it.
    const later = summaryOf(histories, at(5_001), FAR_AWAY);
    expect(later).toMatchObject({ stopped: [], aboveAutonomy: [] });
    expect(summaryOf(histories, BEGINNING, at(4_999)).aboveAutonomy).toEqual([]);
  });

  it("does not tell as stopped a stream that was stopped and then taken up again, and reached the trunk", async () => {
    const app = testApplication({ clock: handClock(5_000) });
    await plan(app, id("again"), oneStep);
    await tell(app, id("again"), { type: "CancelStream" });
    await tell(app, id("again"), { type: "ResumeStream" });
    await runUntilIdle(app);

    const summary = summaryOf(await historiesOf(app, "again"), BEGINNING, FAR_AWAY);
    expect(summary).toMatchObject({ stopped: [], aboveAutonomy: [] });
    expect(summary.merged.map((each) => each.stream)).toEqual([id("again")]);
  });

  it("lists the changes that ended above what their requests let in by when each ended", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ policy: withReviewer, clock });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    await plan(app, id("first"), oneStep);
    await runUntilIdle(app);
    clock.advance(10);
    await plan(app, id("second"), oneStep);
    await runUntilIdle(app);

    const histories = await historiesOf(app, "second", "first");
    expect(summaryOf(histories, BEGINNING, FAR_AWAY).aboveAutonomy.map((each) => each.stream)).toEqual([
      id("first"),
      id("second"),
    ]);
  });

  it("shows of a change that ended above what its request lets in the commit and the tier of the last time it was assessed", async () => {
    const app = testApplication({ policy: withReviewer, clock: handClock(5_000) });
    app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
    // The first reading sends the work back, so the change is assessed twice, at two commits.
    let readings = 0;
    const finding = { path: ".env.production", problem: "It holds a key.", evidence: "line 1" };
    app.world.onReview = () =>
      readings++ === 0 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, id("held"), oneStep);
    await runUntilIdle(app);
    const histories = await historiesOf(app, "held");

    const assessed =
      histories[0]?.flatMap(({ body }) => (body.type === "ChangeAssessed" ? [body] : [])) ?? [];
    expect(assessed).toHaveLength(2);
    expect(assessed[0]?.head).not.toBe(assessed[1]?.head);
    const [above] = summaryOf(histories, BEGINNING, FAR_AWAY).aboveAutonomy;
    expect(above).toMatchObject({ head: assessed[1]?.head, tier: "T3" });
  });
});
