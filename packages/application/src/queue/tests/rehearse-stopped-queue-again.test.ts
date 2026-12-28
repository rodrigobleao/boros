import { MS_PER_MINUTE, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import {
  ABORTED,
  abortGatesOf,
  CAUSE_ABORTED,
  parkByCause,
  readStopsOf,
  stopQueueByCause,
} from "../../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const other = StreamIdSchema.parse("stream-2");
const PARKED = { status: "parked", reason: "could_not_run" };

function shopRevisiting(times: number) {
  const clock = handClock();
  const policy = PolicySchema.parse({ ...TEST_POLICY, revisit: { times } });
  const app = testApplication({ clock, policy });
  const passNextRehearsal = async (): Promise<readonly StreamId[] | undefined> => {
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    return (await readStopsOf(app)).at(-1)?.ended?.resumed;
  };
  return { app, passNextRehearsal };
}

async function stopAgainAfterFirstRehearsal(times: number) {
  const shop = shopRevisiting(times);
  const { app, passNextRehearsal } = shop;
  await parkByCause(app, [stream]);
  await stopQueueByCause(app, "stop-1");
  abortGatesOf(app, (id) => id === stream);
  expect(await passNextRehearsal()).toEqual([stream]);
  expect(await statusOf(app, stream)).toMatchObject(PARKED);
  return shop;
}

describe("a stream that a passing rehearsal took up", () => {
  it("is taken up by a command whose id is made of the same text in every version, since the log keeps it", async () => {
    const { app } = await stopAgainAfterFirstRehearsal(0);
    const resumed = (await historyOf(app, stream)).filter(({ body }) => body.type === "StreamResumed");
    const text = JSON.stringify(["taken up by a passing rehearsal", "stop-1", stream]);
    expect(resumed.map(({ meta }) => meta.causedBy)).toEqual([app.ids.of(text)]);
  });

  it("is not taken up again by the next passing rehearsal when it stopped for the same cause with no progress since", async () => {
    const { app, passNextRehearsal } = await stopAgainAfterFirstRehearsal(0);
    abortGatesOf(app, (id) => id === stream || id === other);
    await plan(app, other, oneStep);
    await runUntilIdle(app);
    await stopQueueByCause(app, "stop-2");
    abortGatesOf(app, (id) => id === stream);
    const kept = await historyOf(app, stream);

    expect(await passNextRehearsal()).toEqual([other]);
    expect((await statusOf(app, other)).status).toBe("merged");
    expect(await historyOf(app, stream)).toEqual(kept);

    await stopQueueByCause(app, "stop-3");
    expect(await passNextRehearsal()).toEqual([]);
    expect(await historyOf(app, stream)).toEqual(kept);
  });

  it("is taken up again once it made progress since, as when its owner took it up", async () => {
    const { app, passNextRehearsal } = await stopAgainAfterFirstRehearsal(0);
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject(PARKED);
    await stopQueueByCause(app, "stop-2");
    abortGatesOf(app, () => false);

    expect(await passNextRehearsal()).toEqual([stream]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is taken up again when it stopped for another cause, and not when it comes back to the first with no progress", async () => {
    const { app, passNextRehearsal } = shopRevisiting(0);
    await parkByCause(app, [stream]);
    await stopQueueByCause(app, "stop-1");
    const endWithCode = (exitCode: number) => {
      app.world.onGate = (_gate, _seen, { workspace }) =>
        workspace.stream === stream ? { ...ABORTED, exitCode } : { kind: "passed" };
    };
    endWithCode(137);
    expect(await passNextRehearsal()).toEqual([stream]);

    const killed = { ...CAUSE_ABORTED, firstLines: "ended by a signal, with exit code 137\nAborted" };
    await stopQueueByCause(app, "stop-2", killed);
    endWithCode(ABORTED.exitCode);
    expect(await passNextRehearsal()).toEqual([stream]);
    await stopQueueByCause(app, "stop-3");
    expect(await passNextRehearsal()).toEqual([]);
    expect(await statusOf(app, stream)).toMatchObject(PARKED);
  });

  it("still has the ordinary revisits left to it, which take it up by the clock once the stop is over", async () => {
    const { app, passNextRehearsal } = await stopAgainAfterFirstRehearsal(2);
    await stopQueueByCause(app, "stop-2");
    abortGatesOf(app, () => false);
    expect(await passNextRehearsal()).toEqual([]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const resumes = (await historyOf(app, stream)).filter(({ body }) => body.type === "StreamResumed");
    expect(resumes.map(({ meta }) => meta.actor.kind)).toEqual(["system", "system"]);
  });
});
