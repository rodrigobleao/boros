import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { APPROVED } from "../testing/endings.ts";
import { TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { letWorkSettle, oneStep, plan, statusOf, until } from "../testing/requests.ts";

const reader = { runtime: "fake", model: "the-reader" };

const oneReadPlace = PolicySchema.parse({
  ...TEST_POLICY,
  maxConcurrentStreams: 1,
  review: { fromTier: "T0" },
  routes: { ...TEST_POLICY.routes, implement: { runtime: "fake", model: "the-writer" }, review: reader },
});

const [first, second] = [StreamIdSchema.parse("stream-1"), StreamIdSchema.parse("stream-2")];

const HOLD_MS = 30 * MS_PER_MINUTE;

describe("a stream whose review waited out a hold of its runtime while another took the only place", () => {
  it("starts its review only after the run that took the place ends, though its hold is over", async () => {
    const clock = handClock();
    const app = testApplication({ policy: oneReadPlace, clock });
    const resetsAt = InstantSchema.parse(clock.now() + HOLD_MS);
    const said: string[] = [];
    let endTheSecond: () => void = () => {};
    const untilTold = new Promise<void>((resolve) => {
      endTheSecond = () => {
        said.push(`the run of ${second} ends`);
        resolve();
      };
    });
    let refused = false;
    app.world.onRun = async ({ workspace }) => {
      if (workspace.stream === second) await untilTold;
      return { kind: "succeeded", summary: "done" };
    };
    app.world.onReview = ({ workspace }) => {
      if (!refused) {
        refused = true;
        return { kind: "postponed", why: "out of quota", until: resetsAt, model: reader.model };
      }
      said.push(`the review of ${workspace.stream} starts`);
      return APPROVED;
    };
    let lookAgain: () => void = () => {};
    const asked = () =>
      new Promise<void>((resolve) => {
        lookAgain = resolve;
      });

    await plan(app, first, oneStep);
    await plan(app, second, oneStep);
    const working = runUntilIdle(app, asked);
    await until(() => app.world.requests.some(({ workspace }) => workspace.stream === second));
    expect(await statusOf(app, first)).toMatchObject({ status: "reviewing", hold: { until: resetsAt } });

    clock.advance(HOLD_MS);
    lookAgain();
    await letWorkSettle();
    expect(said).toEqual([]);

    endTheSecond();
    await working;
    expect(said.slice(0, 2)).toEqual([`the run of ${second} ends`, `the review of ${first} starts`]);
    expect((await statusOf(app, first)).status).toBe("merged");
    expect((await statusOf(app, second)).status).toBe("merged");
  });
});
