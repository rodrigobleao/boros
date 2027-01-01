import { MINUTES_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND, type StreamId } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { positionsInEntryLine } from "../merge/entry-line.ts";
import { streamsOf } from "../service/front.ts";
import { runUntilIdle } from "../service/run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import { entriesInOrder, first, second, third } from "../testing/entry-line.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { runPastPauses, workOverPausesFor } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf } from "../testing/requests.ts";
import { shopAtSilentForge } from "../testing/silent-forge.ts";
import { sayUrgency } from "../testing/urgency.ts";

const HOUR_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;
const streams = [first, second, third];

async function readLine(app: TestApplication): Promise<StreamId[]> {
  const positions = await positionsInEntryLine(app, await streamsOf(app, PROJECT_CHECKED_ONCE_WHOLE));
  return [...positions].toSorted(([, one], [, other]) => one.position - other.position).map(([id]) => id);
}

async function threeInLineAtSilentForge() {
  const shop = shopAtSilentForge({ doesTrunkMove: true });
  const { app, checks } = shop;
  checks.fallSilentAt("entry");
  for (const id of streams) await plan(app, id, oneStep);
  await runUntilIdle(app);
  expect(await readLine(app)).toEqual(streams);
  expect((await statusOf(app, first)).status).toBe("reverifying");
  return shop;
}

async function readLogsBehind(app: TestApplication) {
  return { second: await historyOf(app, second), third: await historyOf(app, third) };
}

describe("the line to the trunk while the forge gives its first no answer", () => {
  it("stands for an hour: no stream behind is put on the trunk or asks the forge, and then each enters in its turn", async () => {
    const { app, clock, checks } = await threeInLineAtSilentForge();
    const [logs, asked] = [await readLogsBehind(app), checks.judged.length];
    await workOverPausesFor(app, clock, HOUR_MS);

    expect(await readLine(app)).toEqual(streams);
    expect(await readLogsBehind(app)).toEqual(logs);
    for (const id of [second, third]) expect((await statusOf(app, id)).status).toBe("integrating");
    expect(new Set(checks.judged.slice(asked))).toEqual(new Set([checks.failedReads[0]?.commit]));
    expect(entriesInOrder(app)).toEqual([]);

    checks.answerAgain();
    await runPastPauses(app, clock);
    expect(entriesInOrder(app)).toEqual(streams);
  });

  it("keeps its first also when an urgent stream comes, which is then the next", async () => {
    const { app, clock, checks } = await threeInLineAtSilentForge();
    await sayUrgency(app, third, true);
    await workOverPausesFor(app, clock, HOUR_MS);
    expect(await readLine(app)).toEqual([first, third, second]);
    expect((await statusOf(app, third)).status).toBe("integrating");

    checks.answerAgain();
    await runPastPauses(app, clock);
    expect(entriesInOrder(app)).toEqual([first, third, second]);
  });

  it("keeps its first also for the boros that takes the place of one that died, which reads no earlier", async () => {
    const { startBoros, clock, checks } = await threeInLineAtSilentForge();
    const next = startBoros("second");
    await sayUrgency(next, third, true);
    await runUntilIdle(next);
    expect(checks.failedReads).toHaveLength(1);
    await workOverPausesFor(next, clock, HOUR_MS);
    expect(await readLine(next)).toEqual([first, third, second]);

    checks.answerAgain();
    await runPastPauses(next, clock);
    expect(entriesInOrder(next)).toEqual([first, third, second]);
  });
});

describe("a round of the first of the line that passed while the forge gave no answer", () => {
  it("is found at the next read, and no round is asked for a second time", async () => {
    const { app, world, clock, checks } = await threeInLineAtSilentForge();
    const offered = () => new Set(world.candidates.offered);
    const offeredBefore = offered();
    await workOverPausesFor(app, clock, 20 * MS_PER_SECOND);
    checks.answerAgain();
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([]);
    expect(offered()).toEqual(offeredBefore);

    const asked = checks.judged.length;
    clock.advance(10 * MS_PER_SECOND);
    await runUntilIdle(app);
    expect(entriesInOrder(app)[0]).toBe(first);
    expect(checks.judged[asked]).toBe(checks.failedReads[0]?.commit);
  });
});
