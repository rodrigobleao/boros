import { InstantSchema, PolicySchema, StreamIdSchema, wantsPlace } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../log/history.ts";
import type { WorkStore } from "../ports.ts";
import { ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { FakeChecks } from "../testing/checks.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { oneStep, plan, statusOf, until } from "../testing/requests.ts";

const PLACES = 4;
const policy = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: PLACES });
const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});

const firstFour = [1, 2, 3, 4].map((n) => StreamIdSchema.parse(`stream-${n}`));
const fifth = StreamIdSchema.parse("stream-5");
const NO_RUNTIME_HOLDS_THESE_STREAMS_AT = InstantSchema.parse(0);
const all = [...firstFour, fifth];

/**
 * A store that writes down how many streams hold a place at the end of every transaction. A stream
 * changes in a transaction and nowhere else, so no moment is left out.
 */
function countingPlaces(store: WorkStore, held: number[]): WorkStore {
  return {
    transaction: (work) =>
      store.transaction(async (tx) => {
        const answer = await work(tx);
        const states = await Promise.all(all.map(async (id) => stateOf(await tx.eventsOf(id))));
        held.push(states.filter((state) => wantsPlace(state, NO_RUNTIME_HOLDS_THESE_STREAMS_AT)).length);
        return answer;
      }),
    close: () => store.close(),
  };
}

describe("streams that wait only for the checks at their remote, as many as the policy has places", () => {
  it("leave their places to a fifth request, which starts and enters the trunk while they wait, and enter it once the checks answer", async () => {
    const checks = new FakeChecks();
    checks.holdNext(PLACES);
    const held: number[] = [];
    const app = testApplication({ project, policy, checks, store: countingPlaces(new MemoryStore(), held) });
    let endTheFifth: () => void = () => {};
    const untilTold = new Promise<void>((resolve) => {
      endTheFifth = resolve;
    });
    app.world.onRun = async ({ workspace }) => {
      if (workspace.stream === fifth) await untilTold;
      return { kind: "succeeded", summary: "done" };
    };
    const theFour = () => Promise.all(firstFour.map((id) => statusOf(app, id)));
    const waitingForChecks = firstFour.map(() => ({ status: "checking" }));

    for (const id of all) await plan(app, id, oneStep);
    const working = runUntilIdle(app);

    // The run of the fifth goes on, and the four wait for a forge that has not answered.
    await until(
      () =>
        checks.judged.length === PLACES &&
        app.world.requests.some((request) => request.workspace.stream === fifth),
    );
    expect(await theFour()).toMatchObject(waitingForChecks);
    expect((await statusOf(app, fifth)).status).toBe("running");

    endTheFifth();
    await until(async () => (await statusOf(app, fifth)).status === "merged");
    expect(await theFour()).toMatchObject(waitingForChecks);

    checks.letGo();
    await working;
    const ended = await Promise.all(all.map(async (id) => (await statusOf(app, id)).status));
    expect(ended).toEqual(all.map(() => "merged"));
    expect(Math.max(...held)).toBe(PLACES);
  });
});
