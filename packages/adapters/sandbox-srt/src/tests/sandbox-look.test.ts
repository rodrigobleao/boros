import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { IsolationSchema } from "@boros/application";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { MachineOfLook } from "../look-folders.ts";
import type { JobRunner } from "../probe-outcomes.ts";
import { lookAtSandbox } from "../sandbox-look.ts";
import { isEachAsItShouldBe } from "../sandbox-probe.ts";
import { lookThatPlays, machineOver, START_OF_THIS_PROCESS } from "../testing/played-look.ts";
import { listenerThatHears, runnerThatPlays, SANDBOX_OF_MACOS } from "../testing/played-probe.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-sandbox-look-tests-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const isolation = IsolationSchema.parse({});
const DIGEST_OF_START_OF_ANOTHER = "0123456789abcdef";
const ENDED_PID = 4_000_001;
const LIVING_PID = 4_000_002;
const START_OF_LIVING = "start of another look";
const DIGEST_OF_START_OF_LIVING = "dc16506e33da00e3";

let folders = 0;
let temporaryFolder: string;
beforeEach(() => {
  temporaryFolder = join(root, `temporary-${++folders}`);
  mkdirSync(temporaryFolder);
});

const nameOfLook = (pid: number, digest = DIGEST_OF_START_OF_ANOTHER, suffix = "aB3dE6") =>
  `boros-sandbox-look-${pid}-${digest}-${suffix}`;

function leaveFolder(name: string, ...jobs: string[]): string {
  const folder = join(temporaryFolder, name);
  mkdirSync(folder);
  for (const job of jobs) mkdirSync(join(folder, "probed-home", "jobs", job), { recursive: true });
  return folder;
}

async function lookOver(machine: Partial<MachineOfLook> = {}) {
  const { look } = lookThatPlays(temporaryFolder, {
    sandbox: SANDBOX_OF_MACOS,
    machine: {
      startOf: async (pid) => {
        if (pid === process.pid) return START_OF_THIS_PROCESS;
        return pid === LIVING_PID ? START_OF_LIVING : undefined;
      },
      ...machine,
    },
  });
  const { probe, notCleared } = await look(isolation);
  return { isProven: isEachAsItShouldBe(probe), probe, notCleared };
}

const ALL_WELL = { isProven: true, notCleared: [] };

describe("the folder of a look at the sandbox", () => {
  it("is new, in the temporary folder of the system, for its owner alone, and gone when the look ends", async () => {
    const link = join(root, `link-${folders}`);
    symlinkSync(temporaryFolder, link);
    const { runJob, asked } = runnerThatPlays(SANDBOX_OF_MACOS);
    const seenWhileProbing: { name: string; mode: number }[] = [];
    const runJobAndSee: JobRunner = (dir, command) => {
      for (const name of readdirSync(temporaryFolder))
        seenWhileProbing.push({ name, mode: statSync(join(temporaryFolder, name)).mode % 0o1000 });
      return runJob(dir, command);
    };
    const { listen } = listenerThatHears(false);
    const { probe, notCleared } = await lookAtSandbox(isolation, {
      machine: machineOver(link),
      probe: { platform: "darwin", listen, runJob: runJobAndSee },
    });

    expect(isEachAsItShouldBe(probe)).toBe(true);
    expect(notCleared).toEqual([]);
    const name = seenWhileProbing[0]?.name ?? "";
    expect(name).toMatch(new RegExp(`^boros-sandbox-look-${process.pid}-[0-9a-f]{16}-[0-9A-Za-z]{6}$`));
    expect(seenWhileProbing).toEqual(Array(6).fill({ name, mode: 0o700 }));
    expect(new Set(asked.map(({ dir }) => dirname(dir)))).toEqual(
      new Set([join(temporaryFolder, name, "probed-home", "jobs")]),
    );
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });

  it("is gone too when the probe could not be made, and each of its jobs was ended first", async () => {
    const ended: string[] = [];
    const { probe, notCleared } = await lookAtSandbox(isolation, {
      machine: machineOver(temporaryFolder, {
        endJob: async (dir) => {
          expect(existsSync(dir)).toBe(true);
          ended.push(basename(dir));
        },
      }),
      probe: {
        listen: listenerThatHears(false).listen,
        sandbox: () => () => (command, dir) => {
          mkdirSync(dir, { recursive: true });
          if (basename(dir) === "git") throw new Error("no room for the settings of a job");
          return command;
        },
      },
    });
    expect(probe).toEqual({ kind: "could-not-be-made", why: "no room for the settings of a job" });
    expect(notCleared).toEqual([]);
    expect(ended.toSorted()).toEqual(["git", "node"]);
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });

  it("is never made when the system does not say when this process started, and the look says why", async () => {
    const why = "The processes of the machine could not be listed: spawn EPERM";
    const told = await lookOver({
      ownStart: () => {
        throw new Error(why);
      },
    });
    expect(told).toEqual({ isProven: false, probe: { kind: "could-not-be-made", why }, notCleared: [] });
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });

  it("is not missed when something else removed it before the look ended", async () => {
    const endJob = async () => rmSync(temporaryFolder, { recursive: true, force: true });
    expect(await lookOver({ endJob })).toMatchObject(ALL_WELL);
  });

  it("is told of when it cannot be cleared, and is cleared by the next look of the same process", async () => {
    const endJob = () => Promise.reject(new Error("they do not end"));
    expect(await lookOver({ endJob })).toMatchObject({ isProven: true, notCleared: ["they do not end"] });
    expect(readdirSync(temporaryFolder)).toHaveLength(1);

    const cleared: string[] = [];
    const next = await lookOver({ endJob: async (dir) => void cleared.push(basename(dir)) });
    expect(next).toMatchObject(ALL_WELL);
    expect(cleared).toHaveLength(12);
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });

  it("is one of its own for each of two looks at the same time in one process, and both end well", async () => {
    const both = await Promise.all([lookOver(), lookOver()]);
    expect(both).toMatchObject([ALL_WELL, ALL_WELL]);
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });
});

describe("a look that begins while another of the same process is under way", () => {
  it("leaves the folder of the other, and what the other is clearing", async () => {
    leaveFolder(nameOfLook(ENDED_PID), "node");
    const ended: string[] = [];
    const inside: object[] = [];
    const lookBeside = async (dir: string) => {
      ended.push(dir);
      inside.push(await lookOver({ endJob: async (other) => void ended.push(other) }));
      expect(existsSync(dir), dir).toBe(true);
    };
    expect(await lookOver({ endJob: lookBeside })).toMatchObject(ALL_WELL);
    expect(inside).toHaveLength(7);
    expect(inside).toMatchObject(Array(7).fill(ALL_WELL));
    expect(new Set(ended).size).toBe(ended.length);
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });
});

describe("what a look that was killed left in the temporary folder", () => {
  it.each([
    { how: "its process is gone", name: nameOfLook(ENDED_PID) },
    { how: "its process number belongs to a process that started later", name: nameOfLook(LIVING_PID) },
    { how: "its process number is the one of this look", name: nameOfLook(process.pid) },
  ])("is cleared, each of its jobs ended before the folder goes, when $how", async ({ name }) => {
    leaveFolder(name, "node", "connect");
    leaveFolder(nameOfLook(ENDED_PID, DIGEST_OF_START_OF_ANOTHER, "Empty1"));
    const ended: string[] = [];
    const endJob = async (dir: string) => {
      expect(existsSync(dir), dir).toBe(true);
      ended.push(basename(dir));
    };
    expect(await lookOver({ endJob })).toMatchObject(ALL_WELL);
    expect(ended.slice(0, 2).toSorted()).toEqual(["connect", "node"]);
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });

  it("is cleared by one look alone when two find it at the same time", async () => {
    leaveFolder(nameOfLook(ENDED_PID), "node");
    const ended: string[] = [];
    const endJob = async (dir: string) => {
      if (dir.includes("aB3dE6")) ended.push(dir);
    };
    const looks = await Promise.all([lookOver({ endJob }), lookOver({ endJob })]);
    expect(looks).toMatchObject([ALL_WELL, ALL_WELL]);
    expect(ended).toHaveLength(1);
    expect(readdirSync(temporaryFolder)).toEqual([]);
  });

  it("is told of when it cannot be cleared, and the sandbox is proven all the same", async () => {
    leaveFolder(nameOfLook(ENDED_PID), "node");
    const endJob = async (dir: string) => {
      if (dir.includes("aB3dE6")) throw new Error(`they do not end: ${basename(dir)}`);
    };
    const told = await lookOver({ endJob });
    expect(told).toMatchObject({ isProven: true, notCleared: ["they do not end: node"] });
    expect(readdirSync(temporaryFolder)).toHaveLength(1);
  });

  it("is told of when nobody can say whether its look is still under way, and is left there", async () => {
    const left = leaveFolder(nameOfLook(ENDED_PID), "node");
    const startOf = () => Promise.reject(new Error("the processes could not be listed"));
    expect(await lookOver({ startOf })).toMatchObject({
      isProven: true,
      notCleared: ["the processes could not be listed"],
    });
    expect(existsSync(join(left, "probed-home", "jobs", "node"))).toBe(true);
  });

  it("is nothing to tell of when it goes while it is looked at", async () => {
    const left = leaveFolder(nameOfLook(ENDED_PID));
    const startOf = async () => {
      rmSync(left, { recursive: true, force: true });
      return undefined;
    };
    expect(await lookOver({ startOf })).toMatchObject(ALL_WELL);
  });
});

describe("what a look never touches in the temporary folder", () => {
  it("is the folder of a look under way in another process, also one that holds nothing yet", async () => {
    const begun = leaveFolder(nameOfLook(LIVING_PID, DIGEST_OF_START_OF_LIVING, "Begun1"));
    const atWork = leaveFolder(nameOfLook(LIVING_PID, DIGEST_OF_START_OF_LIVING, "AtWork"), "node");
    expect(await lookOver()).toMatchObject(ALL_WELL);
    expect(existsSync(begun)).toBe(true);
    expect(existsSync(join(atWork, "probed-home", "jobs", "node"))).toBe(true);
  });

  it.each([
    "boros-sandbox-look-notes",
    "boros-sandbox-look-tests-aB3dE6",
    `my-${nameOfLook(ENDED_PID)}`,
    `${nameOfLook(ENDED_PID)}.kept`,
    nameOfLook(ENDED_PID, DIGEST_OF_START_OF_ANOTHER.slice(1)),
    nameOfLook(ENDED_PID, `${DIGEST_OF_START_OF_ANOTHER}0`),
    nameOfLook(ENDED_PID, "0123456789ABCDEF"),
    nameOfLook(ENDED_PID, DIGEST_OF_START_OF_ANOTHER, "aB3dE"),
    nameOfLook(ENDED_PID, DIGEST_OF_START_OF_ANOTHER, "aB3dE67"),
    nameOfLook(ENDED_PID, DIGEST_OF_START_OF_ANOTHER, "aB_dE6"),
    `boros-sandbox-look-x-${DIGEST_OF_START_OF_ANOTHER}-aB3dE6`,
    `boros-sandbox-look--${DIGEST_OF_START_OF_ANOTHER}-aB3dE6`,
  ])("is a folder whose name no look gives: %s", async (name) => {
    leaveFolder(name, "node");
    expect(await lookOver()).toMatchObject(ALL_WELL);
    expect(readdirSync(temporaryFolder)).toEqual([name]);
  });

  it("is a file or a link that has the name of a folder of a look", async () => {
    const elsewhere = join(root, "of-the-user");
    mkdirSync(join(elsewhere, "kept"), { recursive: true });
    const link = nameOfLook(ENDED_PID, DIGEST_OF_START_OF_ANOTHER, "ALink1");
    const file = nameOfLook(ENDED_PID, DIGEST_OF_START_OF_ANOTHER, "BFile1");
    symlinkSync(elsewhere, join(temporaryFolder, link));
    writeFileSync(join(temporaryFolder, file), "kept");
    expect(await lookOver()).toMatchObject(ALL_WELL);
    expect(readdirSync(temporaryFolder).toSorted()).toEqual([link, file]);
    expect(readdirSync(elsewhere)).toEqual(["kept"]);
  });

  it("is a folder that belongs to another user of the machine", async () => {
    const left = leaveFolder(nameOfLook(ENDED_PID), "node");
    const { uid } = statSync(left);
    expect(await lookOver({ userId: () => uid + 1 })).toMatchObject(ALL_WELL);
    expect(existsSync(join(left, "probed-home", "jobs", "node"))).toBe(true);
    expect(await lookOver({ userId: () => uid })).toMatchObject(ALL_WELL);
    expect(existsSync(left)).toBe(false);
  });
});
