import { describe, expect, it } from "vitest";
import { releaseStranded, runUntilIdle, startReadyStreams } from "./run.ts";
import { testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

describe("a stream that waits for an answer nobody will give", () => {
  it("is parked, saying so, instead of holding its place for ever", async () => {
    const app = testApplication({});
    plan(app, stream, oneStep);
    startReadyStreams(app);
    // What no rule allows: the effect that the stream waits for is gone, and no report came of it.
    app.store.transaction((tx) => {
      for (const pending of tx.pendingEffects()) tx.completeEffect(pending.id);
    });
    expect(statusOf(app, stream).status).toBe("running");

    await runUntilIdle(app);

    expect(statusOf(app, stream)).toEqual({
      status: "parked",
      reason: "effect_failed",
      detail: "The stream waited for an answer that nothing was going to give.",
    });
    expect(app.world.log).toEqual([]);
  });

  it("is told apart from a stream whose effect is pending, which is left alone", () => {
    const app = testApplication({});
    plan(app, stream, oneStep);
    startReadyStreams(app);

    expect(releaseStranded(app)).toBe(0);
    expect(statusOf(app, stream).status).toBe("running");
    expect(historyOf(app, stream).map((event) => event.body.type)).toEqual(["StreamPlanned", "RunStarted"]);
  });

  it("leaves alone a stream that waits for the scheduler, and one that is over", async () => {
    const app = testApplication({});
    plan(app, stream, oneStep);
    expect(releaseStranded(app)).toBe(0);
    await runUntilIdle(app);
    expect(releaseStranded(app)).toBe(0);
    expect(statusOf(app, stream).status).toBe("merged");
  });
});
