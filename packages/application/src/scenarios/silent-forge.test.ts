import { MINUTES_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { runPastPauses, workOverPausesFor } from "../testing/pauses.ts";
import { readWhatPauseKeeps } from "../testing/pauses-given.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import {
  CALL_WITHOUT_ANSWER,
  readOnlyPendingEffect,
  readPendingEffects,
  shopSilentAt,
  WAITS_FOR_FORGE,
} from "../testing/silent-forge.ts";

const HOUR_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;
const SECONDS_OF_READS_IN_AN_HOUR = [
  ...[0, 15, 30, 60, 120, 240, 480, 780, 1080, 1380, 1680],
  ...[1980, 2280, 2580, 2880, 3180, 3480],
];

describe.each(WAITS_FOR_FORGE)("$wait, at a forge that gives no answer", (waited) => {
  async function waitAtSilentForge() {
    const shop = shopSilentAt(waited);
    await plan(shop.app, stream, oneStep);
    await runUntilIdle(shop.app);
    return { ...shop, silentSince: shop.clock.now() };
  }

  it("keeps its effect, with the first words of the silence and the instant of the next read", async () => {
    const { app, silentSince } = await waitAtSilentForge();
    expect(await readOnlyPendingEffect(app)).toMatchObject({
      effect: waited.effect,
      forgeSilence: { since: silentSince, firstFailure: CALL_WITHOUT_ANSWER },
      retryAt: silentSince + 15 * MS_PER_SECOND,
    });
    expect((await statusOf(app, stream)).status).toBe(waited.status);
  });

  it("outlasts an hour of silence with growing pauses, and nothing is counted or written, and nothing told but the silence", async () => {
    const { app, clock, checks, troubles, silentSince } = await waitAtSilentForge();
    const before = await readWhatPauseKeeps(app);
    expect(before.failures).toEqual([0]);

    await workOverPausesFor(app, clock, HOUR_MS);

    const secondsOfReads = checks.failedReads.map(({ at }) => (at - silentSince) / MS_PER_SECOND);
    expect(secondsOfReads).toEqual(SECONDS_OF_READS_IN_AN_HOUR);
    const after = await readWhatPauseKeeps(app);
    expect(after.histories).toEqual(before.histories);
    expect(after.failures).toEqual([0]);
    expect(after.pending).toEqual([
      { ...before.pending[0], retryAt: silentSince + (3480 + 300) * MS_PER_SECOND },
    ]);
    expect(troubles.told).toEqual([]);
  });

  it("goes on once the forge answers, about the one commit that it was asked about all along", async () => {
    const { app, clock, checks } = await waitAtSilentForge();
    await workOverPausesFor(app, clock, HOUR_MS);
    checks.answerAgain();
    const asked = checks.judged.length;
    await runUntilIdle(app);
    expect(checks.judged).toHaveLength(asked);

    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", trunk: { verdict: "green" } });
    const waitedFor = new Set(checks.failedReads.map(({ commit }) => commit));
    expect(waitedFor.size).toBe(1);
    expect(waitedFor).toContain(checks.judged[asked]);
    expect(await readPendingEffects(app)).toEqual([]);
    const kinds = (await historyOf(app, stream)).map(({ body }) => body.type);
    for (const kind of ["GatesAskedAgain", "GatesFailed", "StreamParked", "TrunkUnread"])
      expect(kinds).not.toContain(kind);
  });
});
