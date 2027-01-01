import { describe, expect, it } from "vitest";
import { runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, stream, tell } from "../../testing/requests.ts";
import { spoil } from "../../testing/unreadable.ts";

describe("a run of a stream whose log cannot be read", () => {
  it("starts no agent for a run that answers an earlier one, since what it must be told is in that log", async () => {
    const app = testApplication({});
    app.world.onRun = () => ({ kind: "failed", why: "The model is too slow." });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await tell(app, stream, { type: "ResumeStream" });
    await startReadyStreams(app);
    const runs = app.world.log.filter((line) => line.startsWith("run"));
    await spoil(app.store, stream);

    await runUntilIdle(app);

    expect(runs).not.toEqual([]);
    expect(app.world.log.filter((line) => line.startsWith("run"))).toEqual(runs);
  });
});
