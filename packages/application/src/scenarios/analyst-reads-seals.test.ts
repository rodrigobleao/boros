import { describe, expect, it } from "vitest";
import { handClock } from "../testing/clocks.ts";
import { testApplication } from "../testing/fakes.ts";
import {
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  costOfNextRun,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../testing/past-forecast.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { plan, statusOf, stream, tell, twoSteps } from "../testing/requests.ts";

describe("a step whose first ask of a commit failed until the stream parked", () => {
  it("has its files asked for once, by the ask that committed it after the stream was taken up again", async () => {
    const clock = handClock();
    const app = testApplication({ policy: POLICY_WITH_ANALYST, clock });
    await mergeStreamThatGivesForecast(app);
    const { world } = app;
    const { pathsChangedBySeal, seal } = world;
    const asked: number[] = [];
    world.pathsChangedBySeal = (project, streamAsked, ask) => {
      asked.push(ask);
      return pathsChangedBySeal(project, streamAsked, ask);
    };
    world.seal = async () => {
      throw new Error("The disk is full.");
    };
    world.onRun = () => {
      costOfNextRun(world, COST_OF_RUN_PAST_FORECAST_MICRO_USD);
      return { kind: "succeeded", summary: "It is done." };
    };
    world.onAnalyze = () => ({ answer: "end", why: "The shop keeps no price to export." });
    await plan(app, stream, twoSteps);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });

    const asksOfCommits: number[] = [];
    world.seal = (project, streamSealed, label) => {
      asksOfCommits.push(label.ask);
      return seal.call(world, project, streamSealed, label);
    };
    await tell(app, stream, { type: "ResumeStream" });
    await runPastPauses(app, clock);

    expect(asksOfCommits).toHaveLength(1);
    expect(asked).toEqual(asksOfCommits);
    expect(requestsToAnalyst(world).at(-1)?.brief.opening).toContain(
      ", which changed 1 file:\n- src/stream-1.ts",
    );
  });
});
