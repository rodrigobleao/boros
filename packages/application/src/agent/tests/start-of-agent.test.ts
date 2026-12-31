import { StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../../ports.ts";
import { startReadyStreams } from "../../service/run.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import { oneStep, plan, stream } from "../../testing/requests.ts";
import { givePlace, pendingOf } from "../../testing/sessions-at-work.ts";
import { hasAgentBegun, recordThatAgentBegins, refuseRunToldToEnd } from "../start-of-agent.ts";

const other = StreamIdSchema.parse("stream-2");

async function twoRunsAsked() {
  const app = testApplication({});
  await plan(app, stream, oneStep);
  await plan(app, other, oneStep);
  await startReadyStreams(app);
  const [first, second] = await pendingOf(app);
  if (first === undefined || second === undefined) throw new Error("Two runs were not asked for.");
  return { app, first, second };
}

const hasBegun = (app: TestApplication, pending: PendingEffect) =>
  app.store.transaction((tx) => hasAgentBegun(tx, pending));

describe("whether the agent of an effect began", () => {
  it("is kept for that effect alone, and leaves it due", async () => {
    const { app, first, second } = await twoRunsAsked();
    expect(await hasBegun(app, first)).toBe(false);
    await recordThatAgentBegins(app, first);
    expect(await hasBegun(app, first)).toBe(true);
    expect(await hasBegun(app, second)).toBe(false);
    expect((await pendingOf(app))[0]?.retryAt).toBeLessThan(app.clock.now());
  });
});

describe("the start of a run whose stream was told to end it", () => {
  it("is refused, naming the run, and nothing says that its agent began", async () => {
    const { app, first, second } = await twoRunsAsked();
    await givePlace(app);
    const why = `The run ${first.id} of the stream stream-1 was told to end, and does not start.`;
    await expect(refuseRunToldToEnd(app, first)).rejects.toThrow(new Error(why));
    await expect(recordThatAgentBegins(app, first)).rejects.toThrow(new Error(why));
    expect(await hasBegun(app, first)).toBe(false);
    await expect(refuseRunToldToEnd(app, second)).resolves.toBeUndefined();
  });
});
