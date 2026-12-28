import { describe, expect, it } from "vitest";
import { testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { releaseStranded, runUntilIdle, startReadyStreams } from "../run.ts";

describe("a stream that waits for an answer nobody will give", () => {
  it("is parked, saying so, instead of holding its place for ever", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    // What no rule allows: the effect that the stream waits for is gone, and no report came of it.
    await app.store.transaction(async (tx) => {
      for (const pending of await tx.pendingEffects()) await tx.completeEffect(pending.id);
    });
    expect((await statusOf(app, stream)).status).toBe("running");

    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "The stream waited for an answer that nothing was going to give.",
      at: { status: "running" },
    });
    expect(app.world.log).toEqual([]);
  });

  it("is told apart from a stream whose effect is pending, which is left alone", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    await startReadyStreams(app);

    expect(await releaseStranded(app)).toBe(0);
    expect((await statusOf(app, stream)).status).toBe("running");
    expect((await historyOf(app, stream)).map((event) => event.body.type)).toEqual([
      "StreamPlanned",
      "RunStarted",
    ]);
  });

  it("leaves alone a stream that waits for the scheduler, and one that is over", async () => {
    const app = testApplication({});
    await plan(app, stream, oneStep);
    expect(await releaseStranded(app)).toBe(0);
    await runUntilIdle(app);
    expect(await releaseStranded(app)).toBe(0);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
