import { describe, expect, it } from "vitest";
import { runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
  sealStepsPastForecast,
} from "../../testing/past-forecast.ts";
import { plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";
import { endStopOfQueue, stopQueue } from "../../testing/stopped-queues.ts";

async function stopQueueAtSealPastForecast() {
  const app = testApplication({ policy: POLICY_WITH_ANALYST });
  await mergeStreamThatGivesForecast(app);
  sealStepsPastForecast(app.world);
  const seal = app.world.seal.bind(app.world);
  app.world.seal = async (...asked) => {
    await stopQueue(app);
    app.world.seal = seal;
    return seal(...asked);
  };
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  return app;
}

describe("a stream past its forecast, in a project whose queue is stopped", () => {
  it("waits as any that is ready, and has its analyst asked before its run once the stop is over", async () => {
    const app = await stopQueueAtSealPastForecast();
    expect(await statusOf(app, stream)).toMatchObject({ status: "ready", step: 1 });
    expect(requestsToAnalyst(app.world)).toEqual([]);

    await endStopOfQueue(app);
    app.world.log.length = 0;
    await runUntilIdle(app);
    expect(app.world.log.slice(0, 2)).toEqual(["analyze stream-1", "run stream-1 step 1 attempt 1"]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has the answer of an analyst that was asked before the stop, and no run follows it", async () => {
    const app = await stopQueueAtSealPastForecast();
    await endStopOfQueue(app);
    await startReadyStreams(app);
    await stopQueue(app, undefined, { id: "later-stop" });
    expect((await statusOf(app, stream)).status).toBe("analyzing");

    app.world.log.length = 0;
    await runUntilIdle(app);
    expect(app.world.log).toEqual(["analyze stream-1"]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "ready", forecast: { basis: "analyst" } });
  });
});
