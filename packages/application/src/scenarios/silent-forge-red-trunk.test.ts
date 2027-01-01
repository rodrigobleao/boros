import { MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import { workOverPausesFor } from "../testing/pauses.ts";
import {
  askForWork,
  books,
  breakTrunk,
  countRefusals,
  maps,
  openShop,
  refusalsOf,
  trunksAsked,
} from "../testing/red-trunk.ts";
import { historyOf, statusOf } from "../testing/requests.ts";
import { CALL_WITHOUT_ANSWER, readPendingEffects } from "../testing/silent-forge.ts";
import { RecordedTroubles } from "../testing/troubles.ts";

const HOUR_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;

function openShopSilentAboutTrunk() {
  const shop = openShop();
  const troubles = new RecordedTroubles();
  const app = { ...shop.app, troubles };
  const forge = { isSilent: false };
  shop.checks.beforeAnswer = (commit) => {
    if (forge.isSilent && shop.world.trunkOffers.commits.includes(commit))
      throw new ForgeGaveNoAnswer(CALL_WITHOUT_ANSWER);
  };
  breakTrunk(shop.world);
  const readChecksOnTrunk = () =>
    app.store.transaction((tx) => tx.checksOnTrunkOf(originOfProject(shop.project)));
  const readSilences = async () =>
    (await readPendingEffects(app)).flatMap(({ stream, forgeSilence }) => (forgeSilence ? [stream] : []));
  return { ...shop, app, troubles, forge, readChecksOnTrunk, readSilences };
}

describe("a refusal whose trunk the forge says nothing about", () => {
  it("does not count, for as long as that lasts, and its stream waits for the trunk once the forge says it is red", async () => {
    const { app, clock, troubles, forge, readChecksOnTrunk, readSilences } = openShopSilentAboutTrunk();
    await askForWork(app, books);
    forge.isSilent = true;
    await askForWork(app, maps);
    const before = await historyOf(app, maps);
    expect(await readSilences()).toEqual([maps]);
    await workOverPausesFor(app, clock, HOUR_MS);

    expect(await historyOf(app, maps)).toEqual(before);
    expect((await statusOf(app, maps)).status).toBe("checking");
    expect(await readChecksOnTrunk()).toEqual([]);
    expect(trunksAsked(app)).toBe(1);
    expect(troubles.told.filter(({ wrong }) => wrong.length > 0)).toEqual([]);

    forge.isSilent = false;
    await workOverPausesFor(app, clock, 5 * MS_PER_MINUTE);
    expect(await readChecksOnTrunk()).toMatchObject([{ kind: "red", timesAsked: 1 }]);
    expect(await readSilences()).toEqual([]);
    expect(await refusalsOf(app, maps)).toEqual([]);
    expect(trunksAsked(app)).toBe(1);
  });
});

describe("streams that wait for a red trunk that the forge says nothing about when it is asked again", () => {
  it("go on waiting, and the same question is asked until it is answered", async () => {
    const shop = openShopSilentAboutTrunk();
    const { app, clock, forge, policy, readChecksOnTrunk, readSilences } = shop;
    await askForWork(app, books, maps);
    const known = await readChecksOnTrunk();
    expect(known).toMatchObject([{ kind: "red", timesAsked: 1 }]);
    const refusals = await countRefusals(app, books, maps);
    forge.isSilent = true;
    await workOverPausesFor(app, clock, policy.revisit.afterMinutes * MS_PER_MINUTE + HOUR_MS);

    expect(await readChecksOnTrunk()).toEqual(known);
    expect(await readSilences()).toContain(maps);
    expect(await countRefusals(app, books, maps)).toEqual(refusals);
    expect(trunksAsked(app)).toBe(2);

    forge.isSilent = false;
    await workOverPausesFor(app, clock, 5 * MS_PER_MINUTE);
    expect(await readChecksOnTrunk()).toMatchObject([{ kind: "red", timesAsked: 2 }]);
    expect(await readSilences()).toEqual([]);
    expect(trunksAsked(app)).toBe(2);
  });
});
