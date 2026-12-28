import { InstantSchema, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { failed, historyOfBodies, parked, planned } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;

const factsOfKind = (kind: string, history: readonly StoredEvent[], now = NOW) =>
  evidenceOf(TEST_PROJECT.id, [history], now).facts.filter((fact) => fact.startsWith(`${kind}: `));

const noTurn = (why: string) => ({ type: "RunWithoutTurn", step: 0, attempt: 1, usage: NO_USAGE, why });

async function historyOfRunsWithoutTurn(sayings: readonly string[]) {
  const app = testApplication({ clock: handClock() });
  const { usage } = app.world;
  let runs = 0;
  app.world.onRun = () => {
    const why = sayings[runs++];
    app.world.usage = why === undefined ? usage : { ...usage, turns: 0 };
    return why === undefined ? { kind: "succeeded", summary: "done" } : { kind: "failed", why };
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return { history: await historyOf(app, stream), now: app.clock.now() };
}

describe("what boros measured of runs that ended before their agent had a turn", () => {
  it("tells them though their stream went on and got into the trunk", async () => {
    const { history, now } = await historyOfRunsWithoutTurn(["No session.", "No session."]);
    expect(history.at(-1)?.body.type).toBe("StreamMerged");
    expect(factsOfKind("again", history, now)).toEqual([
      "again: a run ended without its work: No session. » 2 times in 1 stream",
    ]);
  });

  it("tells them once, by the park, when they parked their stream, and still tells one that said other words", async () => {
    const { history, now } = await historyOfRunsWithoutTurn(["No session.", "Refused.", "No session."]);
    expect(factsOfKind("parked", history, now)).toEqual([
      "parked: stream-1, runs_without_turn » 1 time. The last time: Runs in a row that ended before the agent had a turn: 3. The last one said: No session.",
    ]);
    expect(factsOfKind("again", history, now)).toEqual([
      "again: a run ended without its work: Refused. » 1 time in 1 stream",
    ]);
  });

  it("tells the park of its stream alone when none of the runs behind it is known", () => {
    const history = historyOfBodies("books", [
      [SINCE, planned()],
      [SINCE + 10, parked("No session.", "runs_without_turn")],
    ]);
    expect(factsOfKind("parked", history)).toEqual([
      "parked: books, runs_without_turn » 1 time. The last time: No session.",
    ]);
    expect(factsOfKind("again", history)).toEqual([]);
  });

  it("tells them beside a park for another reason that does not say their words", () => {
    const history = historyOfBodies("books", [
      [SINCE, planned()],
      [SINCE + 10, noTurn("No session.")],
      [SINCE + 20, failed],
      [SINCE + 30, parked(failed.why)],
    ]);
    expect(factsOfKind("again", history)).toEqual([
      "again: a run ended without its work: No session. » 1 time in 1 stream",
    ]);
  });
});
