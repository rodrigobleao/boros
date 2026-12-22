import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { testApplication } from "./testing/fakes.ts";
import { oneStep, open, plan, statusOf, stream } from "./testing/requests.ts";

describe("the end of a stream", () => {
  it("is told to the outside once, with what was asked, the commit and what the work consumed", async () => {
    const app = testApplication({});
    await open(app, stream, "Let readers search the catalogue by author.");
    await runUntilIdle(app);

    expect(app.world.notices).toHaveLength(1);
    expect(app.world.notices[0]).toMatchObject({
      organization: "acme",
      project: "shop",
      stream: "stream-1",
      ending: "merged",
      intent: "Let readers search the catalogue by author.",
      commit: app.world.trunk,
      sessions: 2,
      usage: { costMicroUsd: 20_000 },
    });
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });

  it("says why, when the stream stopped without reaching the trunk", async () => {
    const app = testApplication({});
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "expected 2, got 3" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.notices).toMatchObject([
      { ending: "parked", reason: "attempts_exhausted", detail: "The gate tests failed.", sessions: 2 },
    ]);
    expect(app.world.notices[0]).not.toHaveProperty("commit");
  });

  it("is told again when the telling fails, under the same id, until it gets through", async () => {
    const app = testApplication({});
    let attempts = 0;
    app.world.onNotice = () => {
      if (++attempts < 3) throw new Error("the receiver is down");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(attempts).toBe(3);
    expect(app.world.notices).toHaveLength(1);
  });

  it("is given up after three tries, and changes nothing of the stream: the work is in the trunk", async () => {
    const app = testApplication({});
    let attempts = 0;
    app.world.onNotice = () => {
      attempts += 1;
      throw new Error("the receiver is gone");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(attempts).toBe(3);
    expect(app.world.notices).toEqual([]);
    expect(await statusOf(app, stream)).toEqual({ status: "merged", commit: app.world.trunk });
    expect(await app.store.transaction((tx) => tx.pendingEffects())).toEqual([]);
  });

  it("is not told while the stream is still at work", async () => {
    const app = testApplication({});
    app.world.onRun = () => ({ kind: "postponed", why: "out of quota" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.notices).toEqual([]);
  });
});
