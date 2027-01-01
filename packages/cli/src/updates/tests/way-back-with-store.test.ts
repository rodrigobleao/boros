import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { handClock } from "@boros/application/testing";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASKED_BEFORE,
  ASKED_DURING_TRIAL,
  askFor,
  copyOf,
  DOCTOR_OF_DATABASE,
  databaseOf,
  givenUpOf,
  hasStoreGivenUp,
  openChangedStore,
  PREVIOUS_VERSION,
  readStreamsAndClose,
} from "../../testing/changed-store.ts";
import { openTrialBench, type TrialBench, writeStandInVersion } from "../../testing/trial-bench.ts";
import type { EndOfGoingBack } from "../put-back.ts";
import { RUNTIME_OF_THIS_BOROS } from "../self-updates.ts";
import { closeTrialOfUpdate } from "../update-trial.ts";
import { goBackFromTrial } from "../way-back-from-trial.ts";

const WHY = "It did not prove itself in 15 minutes.";
const OWN_START = "now";
const AT_WORK = { pid: 4_000_001, startedAt: "earlier" };

const world = vi.hoisted(() => {
  const nothing: (call: string) => void = () => {};
  const calls: string[] = [];
  return { calls, before: nothing, after: nothing, alive: new Set<number>() };
});
vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => OWN_START,
  startOf: async (pid: number) => {
    if (pid === process.pid) return OWN_START;
    return world.alive.has(pid) ? AT_WORK.startedAt : undefined;
  },
}));
vi.mock("@boros/store-sqlite", async (importOriginal) => {
  const real = await importOriginal<typeof import("@boros/store-sqlite")>();
  const putCopyInPlace: typeof real.putCopyInPlace = (...given) => {
    world.before("the store");
    return real.putCopyInPlace(...given);
  };
  return { ...real, putCopyInPlace };
});
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const nameOf = (path: unknown) => String(path).slice(String(path).lastIndexOf("/") + 1);
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      const call = `${nameOf(from)} to ${nameOf(to)}`;
      world.before(call);
      real.renameSync(from, to);
      world.calls.push(call);
      world.after(call);
    },
    fsyncSync: (file: number) => {
      world.before("force to the disk");
      real.fsyncSync(file);
    },
  };
});

let bench: TrialBench;
beforeEach(() => openBenchOfFailedVersion());
afterEach(() => {
  vi.restoreAllMocks();
  forgetWorld();
  bench.remove();
});

function forgetWorld(): void {
  world.before = () => {};
  world.after = () => {};
  world.alive.clear();
}

async function openBenchOfFailedVersion(doctor = DOCTOR_OF_DATABASE): Promise<void> {
  bench = await openTrialBench({ previous: { ...PREVIOUS_VERSION, doctor } });
  await askFor(ASKED_BEFORE, bench.openStore());
  openChangedStore(bench).close();
  world.calls.length = 0;
}

function goBack(
  endVersionServed: () => Promise<unknown> = async () => world.calls.push("the version ended"),
): Promise<EndOfGoingBack> {
  const runtime = { ...RUNTIME_OF_THIS_BOROS, folder: bench.folder };
  const { given, openStore } = bench;
  return goBackFromTrial({ clock: handClock(), given, runtime, openStore }, bench, WHY, endVersionServed);
}

const shortOf = (commit: string) => commit.slice(0, 10);
const lockFile = () => join(bench.dataDir, "run.lock");
const nothingLost = () =>
  `The store of that version is kept at ${givenUpOf(bench)}, and the store that was put back lacks nothing that was asked, recorded or done in it.`;
const copyRenamed = () => `${basename(copyOf(bench))} to boros.db`;

async function expectPreviousVersionBack(): Promise<void> {
  expect(bench.commits()).toEqual({ runtime: bench.left, previous: undefined, discarded: bench.taken });
  expect(await readStreamsAndClose(bench.openStore())).toEqual([ASKED_BEFORE]);
  expect(hasStoreGivenUp(bench)).toBe(true);
  expect(existsSync(lockFile())).toBe(false);
}

async function expectVersionOnTrialWorks(): Promise<void> {
  expect(bench.commits()).toMatchObject({ runtime: bench.taken, previous: bench.left });
  expect(await readStreamsAndClose(openChangedStore(bench))).toContain(ASKED_BEFORE);
  expect(existsSync(lockFile())).toBe(false);
}

describe("the way back from a version that changed the tables", () => {
  it("puts the store back that the previous version reads, with the commit refused in it", async () => {
    writeStandInVersion(bench.discarded, { serve: "" });

    expect(await goBack()).toEqual({ kind: "wentBack", ofStore: nothingLost() });

    await expectPreviousVersionBack();
    const refusals = (await bench.records()).filter(({ kind }) => kind === "updateRefused");
    expect(refusals).toEqual([
      {
        kind: "updateRefused",
        running: bench.left,
        tried: bench.taken,
        stage: "trial",
        said: `${nothingLost()}\n${WHY}`,
        at: InstantSchema.parse(1_000),
      },
    ]);
    expect(bench.trial()?.givenUp).toEqual({ why: WHY, ofStore: nothingLost() });
  });

  it("puts the folders back before the store, with the version ended and the lock of the data folder held", async () => {
    const holders: string[] = [];
    world.after = (call) => {
      if (!call.includes("trial")) holders.push(JSON.parse(readFileSync(lockFile(), "utf8")).pid);
    };

    await goBack();

    expect(world.calls).toEqual([
      "the version ended",
      `update-trial.json.${process.pid}.tmp to update-trial.json`,
      "boros to boros.discarded",
      "boros.previous to boros",
      copyRenamed(),
    ]);
    expect(holders).toEqual([process.pid, process.pid, process.pid]);
  });

  it("says what the store that failed held and the one put back does not, in the answer and in the record", async () => {
    await askFor(ASKED_DURING_TRIAL, openChangedStore(bench));

    const end = await goBack();

    const lost = [
      `The store of that version is kept at ${givenUpOf(bench)}, and the store that was put back lacks this of it:`,
      `- the request of the stream "${ASKED_DURING_TRIAL}"`,
      expect.stringMatching(new RegExp(`^- \\d+ events? of the stream "${ASKED_DURING_TRIAL}"$`)),
    ];
    expect(end.kind === "wentBack" && end.ofStore?.split("\n")).toEqual(lost);
    const [, refused] = await bench.records();
    expect(refused?.kind === "updateRefused" && refused.said.split("\n")).toEqual([...lost, WHY]);
    await expectPreviousVersionBack();
  });

  it("goes on when the doctor of the previous version finds the rest in order", async () => {
    bench.remove();
    const other = `findings.push({ name: "disk", status: "ok", seen: "Fine." });`;
    await openBenchOfFailedVersion(DOCTOR_OF_DATABASE.replace("console.log", `${other}\n  console.log`));

    expect(await goBack()).toMatchObject({ kind: "wentBack" });

    await expectPreviousVersionBack();
  });

  it("is over once the store is in place, also when the disk fails right after", async () => {
    world.after = (call) => {
      if (call !== copyRenamed()) return;
      world.before = () => {
        throw new Error("The disk is gone.");
      };
    };

    expect(await goBack()).toMatchObject({ kind: "wentBack" });

    await expectPreviousVersionBack();
  });
});

describe("another boros at work in the data folder", () => {
  function startBorosAtWork(onSignal: () => void): string[] {
    world.alive.add(AT_WORK.pid);
    writeFileSync(lockFile(), JSON.stringify(AT_WORK));
    const signals: string[] = [];
    const killProcess = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid !== AT_WORK.pid) return killProcess(pid, signal);
      signals.push(`${signal} after ${world.calls.join(", ")}`);
      onSignal();
      return true;
    });
    return signals;
  }

  it("is ended after the version on trial, and before anything moves", async () => {
    const signals = startBorosAtWork(() => world.alive.clear());

    expect(await goBack()).toMatchObject({ kind: "wentBack" });

    expect(signals).toEqual(["SIGTERM after the version ended"]);
    await expectPreviousVersionBack();
  });

  it("that cannot be ended leaves everything where it is", async () => {
    startBorosAtWork(() => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });

    expect(await goBack()).toEqual({ kind: "nothingMoved", why: "kill EPERM" });

    rmSync(lockFile());
    await expectVersionOnTrialWorks();
  });
});

describe("nothing moves once the version ended, and it can be started again", () => {
  it("moves nothing when the version took a newer commit while the doctor looked", async () => {
    const takeNewer = () =>
      execFileSync("git", [
        ...["-C", bench.folder, "-c", "user.name=test", "-c", "user.email=test@localhost"],
        ...["-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "newer"],
      ]);

    const end = await goBack(async () => takeNewer());

    expect(end).toEqual({
      kind: "nothingMoved",
      why: `the last recorded move put commit ${shortOf(bench.taken)} in ${bench.folder}, where there is commit ${shortOf(bench.commits().runtime ?? "")} now`,
    });
    expect(world.calls).toEqual([]);
  });

  it("moves nothing when its trial was closed meanwhile", async () => {
    const end = await goBack(async () => closeTrialOfUpdate(bench.dataDir));

    expect(end).toEqual({ kind: "nothingMoved", why: "its trial was closed meanwhile" });
    await expectVersionOnTrialWorks();
  });

  it.each(["boros to boros.discarded", "boros.previous to boros", "the store", "the copy to boros.db"])(
    "puts the folders back when this fails: %s",
    async (named) => {
      const failing = named.replace("the copy to boros.db", copyRenamed());
      world.before = (call) => {
        if (call === failing) throw new Error("It is held.");
      };

      const end = await goBack();

      expect(end.kind === "nothingMoved" && end.why).toMatch(/It is held\.$/);
      forgetWorld();
      await expectVersionOnTrialWorks();
    },
  );

  it("puts the folders back when somebody else has the database open", async () => {
    const reader = new DatabaseSync(databaseOf(bench));
    reader.exec("begin; select * from streams;");

    const end = await goBack();

    reader.close();
    expect(end).toEqual({
      kind: "nothingMoved",
      why: `The copy ${copyOf(bench)} was not put in the place of ${databaseOf(bench)}: database is locked`,
    });
    await expectVersionOnTrialWorks();
    expect(hasStoreGivenUp(bench)).toBe(false);
  });
});
