import { runUntilIdle } from "@boros/application";
import { handClock, oneStep, plan, TEST_POLICY, testApplication } from "@boros/application/testing";
import { MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TroublesSaidOnce } from "../troubles.ts";

const gone = { runtime: "fake", model: "the-gone" };
const RETRY_MS = TEST_POLICY.quota.retryMinutes * MS_PER_MINUTE;

const LINE =
  "The model the-gone of the runtime fake does not exist, or the account may not use it, and waiting does not bring it back. Put a model that the account may use in these places of the policy file, and start boros again: `routes.implement`.";

describe("a model that does not exist, as boros says it to its owner", () => {
  it("is said once for all the streams and all the holds, and again only when it was back and went missing", async () => {
    const said: string[] = [];
    const clock = handClock();
    const app = testApplication({
      policy: PolicySchema.parse({ ...TEST_POLICY, routes: { implement: gone } }),
      clock,
      troubles: new TroublesSaidOnce((words) => said.push(words)),
    });
    app.world.remembers = false;
    const missing = {
      kind: "postponed",
      why: "It does not exist.",
      model: gone.model,
      modelMissing: true,
    } as const;
    app.world.onRun = () => missing;
    for (const name of ["one", "two", "three"]) await plan(app, StreamIdSchema.parse(name), oneStep);
    for (let holds = 0; holds < 3; holds++) {
      await runUntilIdle(app);
      clock.advance(RETRY_MS);
    }
    expect(app.world.requests.length).toBeGreaterThan(2);
    expect(said).toEqual([LINE]);

    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    await runUntilIdle(app);
    expect(said).toEqual([LINE]);

    app.world.onRun = () => missing;
    await plan(app, StreamIdSchema.parse("four"), oneStep);
    await runUntilIdle(app);
    expect(said).toEqual([LINE, LINE]);
  });
});
