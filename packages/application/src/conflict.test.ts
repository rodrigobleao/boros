import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "./testing/requests.ts";

/** A stream whose first try at the trunk finds that other work changed the same lines first. */
async function clashingOnce(policy = TEST_POLICY) {
  const app = testApplication({ policy });
  let offered = 0;
  app.world.onIntegrate = () => (offered++ === 0 ? { kind: "conflict" } : undefined);
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

describe("a stream that the trunk refused because other work changed the same lines first", () => {
  it("is put on top of the trunk, settled by an agent, checked again and taken in, with nobody asked", async () => {
    const app = await clashingOnce();

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.opened).toEqual(["prepare stream-1", "replant stream-1"]);
    const kinds = (await historyOf(app, stream)).map((event) => event.body.type);
    expect(kinds.filter((kind) => kind === "StepRetryGranted")).toHaveLength(1);
    expect(kinds).not.toContain("StreamParked");
    expect(app.world.rounds).toHaveLength(2);
  });

  it("tells the agent what happened and what to do with the lines that clash", async () => {
    const app = await clashingOnce();
    const [, again] = app.world.requests.filter((request) => request.purpose === "implement");
    const told = `${again?.brief.opening ?? ""}\n${again?.brief.followUp ?? ""}`;

    expect(told).toContain("the trunk took other work that changed the same lines");
    expect(told).toContain("between lines that start with <<<<<<<, ======= and >>>>>>>");
    expect(told).toContain("leave none of those lines behind");
    expect(again?.attempt).toBe(2);
  });

  it("stops and says why when its step has no attempt left", async () => {
    const once = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const app = await clashingOnce(once);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "The stream changes the same lines as a commit that entered the trunk first.",
    });
    expect(app.world.opened).toEqual(["prepare stream-1"]);
  });
});
