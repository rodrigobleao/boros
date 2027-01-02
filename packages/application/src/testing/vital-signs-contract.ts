import { type CommitId, CommitIdSchema, type Instant, InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { VitalSigns } from "../installation/vital-signs.ts";
import type { Awaitable } from "../ports.ts";

export type VitalSignsUnderTest = {
  readonly signs: VitalSigns;
  startBoros(): Awaitable<unknown>;
  killBoros(): Awaitable<unknown>;
  endPassWell(endedAt: Instant): Awaitable<unknown>;
  takeBackup(takenAt: Instant): Awaitable<unknown>;
  putOnTrial(commit: CommitId): Awaitable<unknown>;
  keepAsUnproven(commit: CommitId, since: Instant): Awaitable<unknown>;
  breakEveryReading(): Awaitable<unknown>;
  holds(): Awaitable<unknown>;
};

const RUNNING = CommitIdSchema.parse("a".repeat(40));
const ANOTHER = CommitIdSchema.parse("b".repeat(40));
const EARLY = InstantSchema.parse(1_000_000);
const NOON = InstantSchema.parse(2_000_000);
const JUST_AFTER_NOON = InstantSchema.parse(2_000_001);
const NOTHING_AGAINST_IT = { kind: "nothingAgainstIt" };

async function readAll({ signs }: VitalSignsUnderTest) {
  return {
    atWork: await signs.isBorosAtWork(),
    lastPass: await signs.whenLastPassEndedWell(),
    newestBackup: await signs.whenNewestBackupWasTaken(NOON),
    standing: await signs.findStandingOfRunningVersion(RUNNING),
  };
}

export function describeVitalSigns(name: string, make: () => Awaitable<VitalSignsUnderTest>): void {
  describe(`${name}, asked for the vital signs of boros`, () => {
    it("says of a boros that never ran that none is at work, and knows no pass, no backup and nothing against its version", async () => {
      expect(await readAll(await make())).toEqual({
        atWork: false,
        lastPass: { kind: "none" },
        newestBackup: undefined,
        standing: NOTHING_AGAINST_IT,
      });
    });

    it("says that a boros is at work from when it starts until it is gone, also when it was killed", async () => {
      const { signs, startBoros, killBoros } = await make();
      await startBoros();
      expect(await signs.isBorosAtWork()).toBe(true);

      await killBoros();
      expect(await signs.isBorosAtWork()).toBe(false);
    });

    it("tells when the last pass ended well, and still does once boros is gone", async () => {
      const { signs, startBoros, killBoros, endPassWell } = await make();
      await startBoros();
      await endPassWell(EARLY);
      await endPassWell(NOON);
      await killBoros();

      expect(await signs.whenLastPassEndedWell()).toEqual({ kind: "ended", endedWellAt: NOON });
    });

    it("tells when the newest backup until now was taken, and leaves out one dated later", async () => {
      const { signs, takeBackup } = await make();
      await takeBackup(NOON);
      await takeBackup(EARLY);
      await takeBackup(JUST_AFTER_NOON);

      expect(await signs.whenNewestBackupWasTaken(JUST_AFTER_NOON)).toBe(JUST_AFTER_NOON);
      expect(await signs.whenNewestBackupWasTaken(NOON)).toBe(NOON);
      expect(await signs.whenNewestBackupWasTaken(EARLY)).toBe(EARLY);
      expect(await signs.whenNewestBackupWasTaken(InstantSchema.parse(EARLY - 1))).toBeUndefined();
    });

    it("says that the version that runs is on trial, and says nothing of another one", async () => {
      const { signs, putOnTrial } = await make();
      await putOnTrial(RUNNING);

      expect(await signs.findStandingOfRunningVersion(RUNNING)).toEqual({ kind: "onTrial" });
      expect(await signs.findStandingOfRunningVersion(ANOTHER)).toEqual(NOTHING_AGAINST_IT);
    });

    it("says since when a version is known not to have proved itself, and nothing else of why", async () => {
      const { signs, putOnTrial, keepAsUnproven } = await make();
      await putOnTrial(RUNNING);
      await keepAsUnproven(RUNNING, EARLY);

      const unproven = { kind: "unprovenAndStays", since: EARLY };
      expect(await signs.findStandingOfRunningVersion(RUNNING)).toEqual(unproven);
      expect(await signs.findStandingOfRunningVersion(ANOTHER)).toEqual(NOTHING_AGAINST_IT);
    });

    it("gives the same answers when it is asked twice, and changes nothing", async () => {
      const underTest = await make();
      await underTest.startBoros();
      await underTest.endPassWell(NOON);
      await underTest.takeBackup(EARLY);
      await underTest.putOnTrial(RUNNING);
      const before = await underTest.holds();
      const first = await readAll(underTest);

      expect(first).toEqual({
        atWork: true,
        lastPass: { kind: "ended", endedWellAt: NOON },
        newestBackup: EARLY,
        standing: { kind: "onTrial" },
      });
      expect(await readAll(underTest)).toEqual(first);
      expect(await underTest.holds()).toEqual(before);
    });

    it("fails when a reading fails, and does not answer that there is nothing", async () => {
      const { signs, breakEveryReading } = await make();
      await breakEveryReading();

      await expect(signs.isBorosAtWork()).rejects.toThrow();
      await expect(signs.whenLastPassEndedWell()).rejects.toThrow();
      await expect(signs.whenNewestBackupWasTaken(NOON)).rejects.toThrow();
      await expect(signs.findStandingOfRunningVersion(RUNNING)).rejects.toThrow();
    });
  });
}
