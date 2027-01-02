import { CommitIdSchema } from "@boros/kernel";
import { describe, expect, it, vi } from "vitest";
import { recordRefusedUpdate, recordStartOfBoros } from "../../installation/installation.ts";
import {
  borosThatIsWell,
  instant,
  PATH_AND_KEY,
  RUNNING,
  START_MS,
} from "../../testing/boros-that-is-well.ts";
import { testApplication } from "../../testing/fakes.ts";
import { BLOG, endStopOfQueue, stopQueue } from "../../testing/stopped-queues.ts";
import { readHealthOfBoros } from "../health-of-boros.ts";

const GIGABYTE = 1_000_000_000;
const BEFORE = CommitIdSchema.parse("b".repeat(40));

describe("the check of the disk", () => {
  it("passes with exactly the floor free, and fails with one byte less", async () => {
    const { readCheck, disk } = await borosThatIsWell();
    disk.free = 5 * GIGABYTE;
    expect(await readCheck("the disk")).toMatchObject({ status: "pass" });

    disk.free -= 1;
    expect(await readCheck("the disk")).toStrictEqual({
      name: "the disk",
      status: "fail",
      seen: "The disk of the data folder has 4 GB free, under the 5 GB of disk.floorGigabytes of the policy, so no run, gate or review starts.",
      advice: "Free space on that disk: the work goes on by itself once there is room.",
    });
  });

  it("warns when the space cannot be read", async () => {
    const { readCheck, disk } = await borosThatIsWell();
    disk.failing = PATH_AND_KEY;
    expect(await readCheck("the disk")).toStrictEqual({
      name: "the disk",
      status: "warn",
      seen: "The free space of the disk of the data folder could not be read.",
      advice: "Run `boros doctor`, which looks at that disk and shows what the system said of it.",
    });
  });

  it("passes and says so when the owner wants no floor, and reads nothing", async () => {
    const { readCheck, disk } = await borosThatIsWell({ disk: { floorGigabytes: 0 } });
    disk.free = 0;
    expect(await readCheck("the disk")).toStrictEqual({
      name: "the disk",
      status: "pass",
      seen: "The free space of the disk is not watched, since disk.floorGigabytes of the policy is 0.",
    });
    expect(disk.reads).toBe(0);
  });
});

describe("the check of the queue", () => {
  it("warns of each project whose queue is stopped and since when, the longest first, until the stop ends", async () => {
    const { app, readCheck } = await borosThatIsWell();
    const early = instant(Date.UTC(2026, 11, 29, 8));
    const late = instant(Date.UTC(2026, 11, 30, 9));
    await stopQueue(app, undefined, { since: late, gate: "/bin/install", firstLines: PATH_AND_KEY });
    const ofShop = "The queue of the project shop has been stopped since 2026-12-30T09:00:00.000Z.";
    const stopped = {
      name: "the queue",
      status: "warn",
      seen: ofShop,
      advice:
        "`boros status` says which command could not run and what it printed. Mend what that command needs: the queue goes on by itself once a rehearsal of the trunk passes.",
      since: late,
    };
    expect(await readCheck("the queue")).toEqual(stopped);

    await stopQueue(app, BLOG, { since: early });
    expect(await readCheck("the queue")).toEqual({
      ...stopped,
      seen: `The queue of the project blog has been stopped since 2026-12-29T08:00:00.000Z. ${ofShop}`,
      since: early,
    });

    await endStopOfQueue(app);
    await endStopOfQueue(app, BLOG);
    expect(await readCheck("the queue")).toMatchObject({ status: "pass" });
  });

  it("fails when the store cannot be read", async () => {
    const { app, readCheck } = await borosThatIsWell();
    vi.spyOn(app.store, "transaction").mockRejectedValue(new Error(PATH_AND_KEY));
    expect(await readCheck("the queue")).toStrictEqual({
      name: "the queue",
      status: "fail",
      seen: "Whether the queue of a project is stopped could not be read from the store.",
      advice: "Run `boros doctor`, which looks at the database and shows what is wrong with it.",
    });
  });
});

describe("the check of the version", () => {
  it("warns while the version that runs is on trial, and passes once it is not", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell();
    vitalSigns.standings.set(RUNNING, { kind: "onTrial" });
    expect(await readCheck("the version")).toStrictEqual({
      name: "the version",
      status: "warn",
      seen: "The version that runs is on trial, and did not prove itself yet.",
      advice:
        "Wait for the trial to end: boros goes back by itself from a version that does not prove itself. `boros put-back` goes back now.",
    });

    vitalSigns.standings.clear();
    expect(await readCheck("the version")).toMatchObject({ status: "pass" });
  });

  it("warns of a version that did not prove itself and stays, and says since when", async () => {
    const { readCheck, vitalSigns } = await borosThatIsWell();
    vitalSigns.standings.set(RUNNING, { kind: "unprovenAndStays", since: instant(7) });
    expect(await readCheck("the version")).toEqual({
      name: "the version",
      status: "warn",
      seen: "The version that runs did not prove itself, and stays since the previous one could not be put back.",
      advice:
        "Run `boros doctor` to see what does not work with it. `boros service install`, run from a version that works, puts that one in its place.",
      since: 7,
    });
  });

  it("is of the commit of the last start in the store, and not of an earlier start or of an update that was refused", async () => {
    const { app, readCheck, vitalSigns } = await borosThatIsWell();
    vitalSigns.standings.set(BEFORE, { kind: "onTrial" });
    const refused = { running: RUNNING, tried: BEFORE, stage: "doctor", at: instant(START_MS) } as const;
    await recordRefusedUpdate(app, { ...refused, printed: "No.", kept: "end" });
    expect(await readCheck("the version")).toMatchObject({ status: "pass" });

    await recordStartOfBoros(app, { version: "0.6.0", commit: BEFORE, at: instant(START_MS) });
    expect(await readCheck("the version")).toMatchObject({ status: "warn" });
  });

  it("warns when the last start names no commit, or no start is known", async () => {
    const { app, readCheck } = await borosThatIsWell();
    const notKnown = {
      name: "the version",
      status: "warn",
      seen: "It is not known which commit of boros runs, so whether it proved itself cannot be told.",
      advice: "Start `boros serve` from a git checkout of boros: each start records the commit it runs.",
    };
    await recordStartOfBoros(app, { version: "0.6.0", at: instant(START_MS) });
    expect(await readCheck("the version")).toStrictEqual(notKnown);

    const neverStarted = await readHealthOfBoros(testApplication({}));
    expect(neverStarted.checks.at(-1)).toStrictEqual(notKnown);
  });

  it("warns when how it stands, or which commit runs, cannot be read", async () => {
    const { app, readCheck, vitalSigns } = await borosThatIsWell();
    const notRead = {
      name: "the version",
      status: "warn",
      seen: "Whether the version that runs proved itself could not be read.",
      advice:
        "Run `boros doctor`, which looks at the database and the data folder. `boros service install`, run from the version that you choose, forgets what was kept of a trial.",
    };
    vitalSigns.failing.findStandingOfRunningVersion = PATH_AND_KEY;
    expect(await readCheck("the version")).toStrictEqual(notRead);

    delete vitalSigns.failing.findStandingOfRunningVersion;
    vi.spyOn(app.store, "transaction").mockRejectedValue(new Error(PATH_AND_KEY));
    expect(await readCheck("the version")).toStrictEqual(notRead);
  });
});
