import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "./run.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { oneStep, plan, statusOf, stream } from "./testing/requests.ts";
import { RecordedTroubles } from "./testing/troubles.ts";
import { spoil, WHY_TOO_LONG } from "./testing/unreadable.ts";

const first = StreamIdSchema.parse("stream-0");

describe("a log that stops being read while other work is under way", () => {
  it("is told of at the next look at the store, and the work that was under way goes on", async () => {
    const troubles = new RecordedTroubles();
    const oneAtATime = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
    const app = testApplication({ troubles, policy: oneAtATime });
    await plan(app, first, oneStep);
    await plan(app, stream, oneStep);
    // The stream that waits for its turn gets an event that cannot be read while the first one runs.
    app.world.onRun = async () => {
      await spoil(app.store, stream);
      return { kind: "succeeded", summary: "done" };
    };

    await runUntilIdle(app);

    expect((await statusOf(app, first)).status).toBe("merged");
    expect(app.world.requests).toHaveLength(1);
    expect(troubles.told.length).toBeGreaterThan(0);
    for (const each of troubles.told) {
      expect(each).toEqual({
        about: "the log of the stream stream-1",
        wrong: [`The event 2 of the stream stream-1 cannot be read. ${WHY_TOO_LONG}`],
      });
    }
  });
});
