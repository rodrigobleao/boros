import { runUntilIdle } from "@boros/application";
import {
  handClock,
  oneStep,
  plan,
  stopQueue,
  TEST_POLICY,
  TEST_PROJECT,
  tell,
  testApplication,
} from "@boros/application/testing";
import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { overview } from "../commands.ts";
import { listLinesOfProjectStatus } from "../status.ts";

const books = StreamIdSchema.parse("books");

describe("boros status, of what waits for the owner", () => {
  it("says it on one line each, after a stopped queue and before the streams, until nothing waits", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, replan: { times: 0 } });
    const app = testApplication({ policy, clock: handClock(1_000) });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await plan(app, books, oneStep);
    await runUntilIdle(app);
    await stopQueue(app);

    const [counts, queue, waiting, ...streams] = await listLinesOfProjectStatus(app, TEST_PROJECT);
    expect(counts).toBe("0 under way, 0 merged in the last 24 hours");
    expect(queue).toMatch(/^The queue of the project shop has been stopped since /);
    expect(waiting).toBe(
      "waiting for you: the stream books, parked as attempts_exhausted since 1970-01-01T00:00:01.000Z: take it up again with boros resume books, or drop it with boros cancel books",
    );
    expect(streams).toEqual(await overview(app));

    await tell(app, books, { type: "CancelStream" });
    expect(await listLinesOfProjectStatus(app, TEST_PROJECT)).toEqual([
      counts,
      queue,
      ...(await overview(app)),
    ]);
  });
});
