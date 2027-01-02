import { describe, expect, it, vi } from "vitest";
import type { VitalSigns } from "../../installation/vital-signs.ts";
import {
  borosThatIsWell,
  instant,
  PATH_AND_KEY,
  RUNNING,
  START_MS,
} from "../../testing/boros-that-is-well.ts";
import { PRINTED_KEY } from "../../testing/printed-keys.ts";
import { HealthOfBorosSchema, readHealthOfBoros } from "../health-of-boros.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const GIGABYTE = 1_000_000_000;

describe("whether boros is well", () => {
  it("is one answer with the five checks in their order, which passes when each of them does", async () => {
    const { app } = await borosThatIsWell();
    const health = await readHealthOfBoros(app);

    expect(health).toEqual({
      status: "pass",
      at: START_MS,
      checks: [
        {
          name: "the work",
          status: "pass",
          seen: "A boros is at work, and the last pass of its work ended well within the 15 minutes of health.passMinutes of the policy.",
          since: START_MS,
        },
        {
          name: "the last backup",
          status: "pass",
          seen: "The newest backup of the database is recent enough: one is due every 24 hours, by backup.everyHours of the policy.",
          since: START_MS,
        },
        {
          name: "the disk",
          status: "pass",
          seen: "The disk of the data folder has at least the 5 GB free of disk.floorGigabytes of the policy.",
        },
        { name: "the queue", status: "pass", seen: "The queue of no project is stopped." },
        { name: "the version", status: "pass", seen: "Nothing speaks against the version that runs." },
      ],
    });
    expect(HealthOfBorosSchema.parse(health)).toEqual(health);
  });

  it("is the worst of its checks, wherever that one is", async () => {
    const { app, vitalSigns, disk } = await borosThatIsWell();
    vitalSigns.standings.set(RUNNING, { kind: "onTrial" });
    const warned = await readHealthOfBoros(app);
    expect(warned.status).toBe("warn");
    expect(HealthOfBorosSchema.parse(warned)).toEqual(warned);

    disk.free = 0;
    expect((await readHealthOfBoros(app)).status).toBe("fail");

    disk.free = 6 * GIGABYTE;
    vitalSigns.standings.clear();
    vitalSigns.atWork = false;
    expect((await readHealthOfBoros(app)).status).toBe("fail");
  });

  it("comes with every check when no reading of the machine or of the store can be made, and quotes none of them", async () => {
    const { app, vitalSigns, disk } = await borosThatIsWell();
    const everyReading: readonly (keyof VitalSigns)[] = [
      "isBorosAtWork",
      "whenLastPassEndedWell",
      "whenNewestBackupWasTaken",
      "findStandingOfRunningVersion",
    ];
    for (const reading of everyReading) vitalSigns.failing[reading] = PATH_AND_KEY;
    disk.failing = PATH_AND_KEY;
    vi.spyOn(app.store, "transaction").mockImplementation(() => {
      throw new Error(PATH_AND_KEY);
    });
    const health = await readHealthOfBoros(app);

    expect(health.status).toBe("fail");
    expect(health.checks.map(({ name, status }) => [name, status])).toEqual([
      ["the work", "fail"],
      ["the last backup", "warn"],
      ["the disk", "warn"],
      ["the queue", "fail"],
      ["the version", "warn"],
    ]);
    expect(HealthOfBorosSchema.parse(health)).toEqual(health);
    const told = JSON.stringify(health);
    expect([told.includes(PRINTED_KEY), told.includes("boros.db")]).toEqual([false, false]);
  });
});

describe("the shape of the answer", () => {
  it("refuses a check that says what is wrong with no advice, one that says more than it may, and a list that is not of five", async () => {
    const { app } = await borosThatIsWell();
    const health = await readHealthOfBoros(app);
    const [first, ...others] = health.checks;
    const isTaken = (changed: object) => HealthOfBorosSchema.safeParse({ ...health, ...changed }).success;
    const isFirstTaken = (changed: object) => isTaken({ checks: [{ ...first, ...changed }, ...others] });

    expect(isFirstTaken({})).toBe(true);
    for (const status of ["warn", "fail"]) {
      expect(isFirstTaken({ status, advice: "Start it." })).toBe(true);
      expect(isFirstTaken({ status })).toBe(false);
      expect(isFirstTaken({ status, advice: "" })).toBe(false);
      expect(isFirstTaken({ status, advice: "Start it.", where: "/data" })).toBe(false);
    }
    expect(isFirstTaken({ where: "/data" })).toBe(false);
    expect(isFirstTaken({ seen: "" })).toBe(false);
    expect(isFirstTaken({ name: "the weather" })).toBe(false);
    expect(isTaken({ where: "/data" })).toBe(false);
    expect(isTaken({ checks: others })).toBe(false);
    expect(isTaken({ checks: [first, ...health.checks] })).toBe(false);
  });
});

describe("the check of the work", () => {
  it.each([
    { named: "the usual limit", parts: {}, limitMs: 15 * MINUTE_MS, words: "15 minutes" },
    {
      named: "a limit of one minute",
      parts: { health: { passMinutes: 1 } },
      limitMs: MINUTE_MS,
      words: "1 minute",
    },
  ])("passes until the last good pass is older than $named, and fails from then on", async (row) => {
    const { readCheck, clock } = await borosThatIsWell(row.parts);
    clock.advance(row.limitMs);
    expect(await readCheck("the work")).toMatchObject({ status: "pass", since: START_MS });

    clock.advance(1);
    expect(await readCheck("the work")).toEqual({
      name: "the work",
      status: "fail",
      seen: `A boros is at work, and the last pass of its work that ended well is older than the ${row.words} of health.passMinutes of the policy.`,
      advice:
        "Run `boros status`, which lists what goes wrong. If nothing there says why, end boros and start it again: the work under way is found again.",
      since: START_MS,
    });
  });

  it("fails when no boros is at work, however new the last pass is, and says when that was", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell();
    vitalSigns.atWork = false;
    const nobody = {
      name: "the work",
      status: "fail",
      seen: "No boros is at work, so no work goes on and no backup is taken.",
      advice:
        "Start it with `boros serve`. When the service is to run it, `boros service status` says whether it is installed and running.",
    };
    expect(await readCheck("the work")).toEqual({ ...nobody, since: START_MS });

    vitalSigns.lastPassEndedWellAt = undefined;
    expect(await readCheck("the work")).toStrictEqual(nobody);
    vitalSigns.failing.whenLastPassEndedWell = PATH_AND_KEY;
    expect(await readCheck("the work")).toStrictEqual(nobody);
  });

  it("fails when no pass is known to have ended well", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell();
    vitalSigns.lastPassEndedWellAt = undefined;
    expect(await readCheck("the work")).toStrictEqual({
      name: "the work",
      status: "fail",
      seen: "A boros is at work, and no pass of its work is known to have ended well.",
      advice:
        "One that has just started needs a moment for its first pass. If this stays, run `boros status`, which lists what goes wrong.",
    });
  });

  it("fails when who is at work, or the last pass, cannot be read", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell();
    vitalSigns.failing.whenLastPassEndedWell = PATH_AND_KEY;
    expect(await readCheck("the work")).toStrictEqual({
      name: "the work",
      status: "fail",
      seen: "When a pass of the work last ended well could not be read.",
      advice:
        "The next pass that ends well writes it again. If this stays, run `boros doctor`, which looks at the data folder.",
    });

    delete vitalSigns.failing.whenLastPassEndedWell;
    vitalSigns.failing.isBorosAtWork = PATH_AND_KEY;
    expect(await readCheck("the work")).toEqual({
      name: "the work",
      status: "fail",
      seen: "Whether a boros is at work in the data folder could not be read.",
      advice: "Run `boros doctor`, which looks at the data folder and at who works in it.",
      since: START_MS,
    });
  });
});

const HOW_BACKUP_IS_TAKEN =
  "A boros that serves takes one at its hourly look. When `boros status` lists one that failed, mend what it says and start boros again, which then tries at once.";

describe("the check of the last backup", () => {
  it.each([
    { everyHours: 24, words: "24 hours" },
    { everyHours: 6, words: "6 hours" },
    { everyHours: 1, words: "1 hour" },
  ])(
    "passes until the newest backup is as old as its interval and one look together, and warns from then on",
    async ({ everyHours, words }) => {
      const { readCheck, clock } = await borosThatIsWell({ backup: { everyHours } });
      clock.advance((everyHours + 1) * HOUR_MS - 1);
      expect(await readCheck("the last backup")).toMatchObject({ status: "pass", since: START_MS });

      clock.advance(1);
      expect(await readCheck("the last backup")).toEqual({
        name: "the last backup",
        status: "warn",
        seen: `The next backup of the database is late: one is due every ${words}, by backup.everyHours of the policy.`,
        advice: HOW_BACKUP_IS_TAKEN,
        since: START_MS,
      });
    },
  );

  it.each([1, 2, 24, 8_760])(
    "warns of a backup two intervals old, with one every %i hours",
    async (every) => {
      const { readCheck, clock } = await borosThatIsWell({ backup: { everyHours: every } });
      clock.advance(2 * every * HOUR_MS);
      expect(await readCheck("the last backup")).toMatchObject({ status: "warn" });
    },
  );

  it("warns when no backup was taken until now, also when one is dated later", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell();
    const none = {
      name: "the last backup",
      status: "warn",
      seen: "There is no backup of the database that was taken until now.",
      advice: HOW_BACKUP_IS_TAKEN,
    };
    vitalSigns.backupsTakenAt = [];
    expect(await readCheck("the last backup")).toStrictEqual(none);
    vitalSigns.backupsTakenAt = [instant(START_MS + 1)];
    expect(await readCheck("the last backup")).toStrictEqual(none);
  });

  it("warns when the backups cannot be read", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell();
    vitalSigns.failing.whenNewestBackupWasTaken = PATH_AND_KEY;
    expect(await readCheck("the last backup")).toStrictEqual({
      name: "the last backup",
      status: "warn",
      seen: "The backups of the database could not be read.",
      advice: "Run `boros doctor`, which looks at the backups and shows what the system said of them.",
    });
  });

  it("passes and says so when the owner wants no backup, whatever is there", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell({ backup: { keepCount: 0 } });
    vitalSigns.failing.whenNewestBackupWasTaken = PATH_AND_KEY;
    expect(await readCheck("the last backup")).toStrictEqual({
      name: "the last backup",
      status: "pass",
      seen: "boros takes no backup by itself, since backup.keepCount of the policy is 0.",
    });
  });
});
