import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InstallationRecord } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { SERVICE_LABEL, service } from "../../service/service.ts";
import { propertyList } from "../../service/service-plist.ts";
import { ENDED_BADLY, ENDED_WELL, said, useCommandLineBench } from "../../testing/command-line-bench.ts";
import { type Answers, serviceBench } from "../../testing/service-bench.ts";
import type { PartsOfCommandLine } from "../command-table.ts";
import { openStoreIn } from "../compose.ts";

const commandLine = useCommandLineBench();
const system = serviceBench();

const NOW = InstantSchema.parse(1_000);
const INSTALLED = { kind: "serviceChangedByHand", change: "installed", at: NOW };
const REMOVED = { kind: "serviceChangedByHand", change: "removed", at: NOW };
const LAUNCHD_REFUSES: Answers = {
  bootstrap: { code: 5, err: "Input/output error" },
  bootout: { code: 5, err: "Input/output error" },
};
const NOT_LOADED: Answers = { bootout: { code: 113 } };

const refuseToOpen = () => {
  throw new Error("the disk is full");
};

async function recordsIn(dataDir: string): Promise<InstallationRecord[]> {
  const store = openStoreIn(dataDir);
  try {
    return await store.transaction((tx) => tx.installationRecords());
  } finally {
    store.close();
  }
}

function carryOutService(
  action: string,
  dataDir: string,
  { launchd = {}, ...parts }: Partial<PartsOfCommandLine> & { readonly launchd?: Answers } = {},
) {
  const words = ["service", action, "--project", system.project("shop.json"), "--data", dataDir];
  const thisMachine = () => system.machine(launchd);
  return commandLine().carryOut(words, { service, thisMachine, openStoreIn, ...parts });
}

function writeServiceFileOf(dataDir: string): void {
  mkdirSync(dirname(system.agent()), { recursive: true });
  const list = propertyList({
    label: SERVICE_LABEL,
    arguments: ["/opt/node/bin/node", "boros.mjs", "serve", "--data", dataDir],
    path: "/usr/bin:/bin",
    workingDirectory: system.folder,
    logFile: join(system.folder, "service.log"),
  });
  writeFileSync(system.agent(), list);
}

describe("boros stop", () => {
  it.each([
    ["a boros and what was under way", { worker: true, jobs: 2 }],
    ["a boros with nothing under way", { worker: true, jobs: 0 }],
    ["one run or gate with no boros working", { worker: false, jobs: 1 }],
  ])("records once that it ended %s, with the instant", async (_what, stopped) => {
    const bench = commandLine();
    const done = await bench.carryOut(["stop", ...bench.ofShop], {
      openStoreIn,
      stopAll: async () => stopped,
    });
    expect(done).toEqual(ENDED_WELL);
    expect(await recordsIn(bench.dataDir)).toEqual([
      {
        kind: "stoppedByHand",
        borosWasWorking: stopped.worker,
        runsAndGatesEnded: stopped.jobs,
        at: NOW,
      },
    ]);
  });

  it("opens no store and records nothing when it found nothing to end", async () => {
    const bench = commandLine();
    expect(await bench.carryOut(["stop", ...bench.ofShop])).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual([["stopAll", bench.dataDir], ...said("stopped 0 under way")]);
  });

  it("says what it ended and ends well when the store refuses the record, and says that it was not recorded", async () => {
    const bench = commandLine();
    const done = await bench.carryOut(["stop", ...bench.ofShop], {
      openStoreIn: refuseToOpen,
      stopAll: async () => ({ worker: true, jobs: 2 }),
    });
    expect(done).toEqual({
      ...ENDED_WELL,
      errorOutput: `boros: what this command did was not recorded in ${bench.dataDir}: the disk is full\n`,
    });
    const [line] = said("stopped 2 under way, and the boros that was working");
    expect(bench.calls).toContainEqual(line);
  });

  it("closes the store when the record itself is refused, and says so", async () => {
    const bench = commandLine();
    const closed: string[] = [];
    const done = await bench.carryOut(["stop", ...bench.ofShop], {
      openStoreIn: () => ({
        transaction: () => Promise.reject(new Error("database is locked")),
        close: () => {
          closed.push("closed");
        },
      }),
      stopAll: async () => ({ worker: false, jobs: 2 }),
    });
    expect(done).toEqual({
      ...ENDED_WELL,
      errorOutput: `boros: what this command did was not recorded in ${bench.dataDir}: database is locked\n`,
    });
    expect(closed).toEqual(["closed"]);
  });
});

describe("boros service install", () => {
  it("records once, in the data folder that was given, that the service was installed", async () => {
    const { dataDir } = commandLine();
    expect(await carryOutService("install", dataDir)).toEqual(ENDED_WELL);
    expect(system.said).toEqual([`the service is installed: ${system.agent()}`]);
    expect(await recordsIn(dataDir)).toEqual([INSTALLED]);
  });

  it("records it in the folder given now, and nothing in the one that the service had before", async () => {
    const bench = commandLine();
    const before = join(bench.folder, "before");
    bench.makeDatabaseIn(before);
    writeServiceFileOf(before);
    expect(await carryOutService("install", bench.dataDir)).toEqual(ENDED_WELL);
    expect(await recordsIn(bench.dataDir)).toEqual([INSTALLED]);
    expect(await recordsIn(before)).toEqual([]);
  });

  it("records nothing of a first install, also when the service makes the database as soon as it is loaded", async () => {
    const bench = commandLine();
    const fresh = join(bench.folder, "fresh");
    expect(await carryOutService("install", fresh)).toEqual(ENDED_WELL);
    expect(existsSync(join(fresh, "boros.db"))).toBe(false);

    const loadedAtOnce = join(bench.folder, "loaded-at-once");
    const loadServiceThatMakesDatabase: typeof service = () => {
      bench.makeDatabaseIn(loadedAtOnce);
      return 0;
    };
    const done = await carryOutService("install", loadedAtOnce, { service: loadServiceThatMakesDatabase });
    expect(done).toEqual(ENDED_WELL);
    expect(await recordsIn(loadedAtOnce)).toEqual([]);
  });
});

describe("boros service remove", () => {
  it("records once, in the data folder that the file of the service names and not in the one given, that it was removed", async () => {
    const bench = commandLine();
    const ofService = join(bench.folder, "of-service");
    bench.makeDatabaseIn(ofService);
    writeServiceFileOf(ofService);
    expect(await carryOutService("remove", bench.dataDir)).toEqual(ENDED_WELL);
    expect(system.said).toEqual(["the service is removed"]);
    expect(await recordsIn(ofService)).toEqual([REMOVED]);
    expect(await recordsIn(bench.dataDir)).toEqual([]);
  });

  it("records nothing when there was nothing to remove", async () => {
    const { dataDir } = commandLine();
    expect(await carryOutService("remove", dataDir, { launchd: NOT_LOADED })).toEqual(ENDED_WELL);
    expect(system.said).toEqual(["there was nothing to remove"]);
    expect(await recordsIn(dataDir)).toEqual([]);
  });

  it("makes no database where the folder of the service holds none", async () => {
    const empty = join(commandLine().folder, "empty");
    mkdirSync(empty);
    writeServiceFileOf(empty);
    expect(await carryOutService("remove", empty)).toEqual(ENDED_WELL);
    expect(existsSync(join(empty, "boros.db"))).toBe(false);
  });

  it("fails as the service does when its file cannot be read, once it was unloaded, and records nothing", async () => {
    const { dataDir } = commandLine();
    writeServiceFileOf(dataDir);
    chmodSync(system.agent(), 0o000);
    const done = await carryOutService("remove", dataDir);
    expect(done.code).toBe(1);
    expect(done.errorOutput).toMatch(/^boros: EACCES: .*\n$/);
    expect(system.calls()[0]).toMatch(/^bootout /);
    expect(await recordsIn(dataDir)).toEqual([]);
  });
});

describe.each(["install", "remove"])("boros service %s", (action) => {
  it("records nothing when launchd refused, and fails as it would have", async () => {
    const { dataDir } = commandLine();
    writeServiceFileOf(dataDir);
    expect(await carryOutService(action, dataDir, { launchd: LAUNCHD_REFUSES })).toEqual(ENDED_BADLY);
    expect(system.complained).toHaveLength(1);
    expect(await recordsIn(dataDir)).toEqual([]);
  });

  it("does what it was asked and ends well when the store refuses the record, and says that it was not recorded", async () => {
    const { dataDir } = commandLine();
    writeServiceFileOf(dataDir);
    expect(await carryOutService(action, dataDir, { openStoreIn: refuseToOpen })).toEqual({
      ...ENDED_WELL,
      errorOutput: `boros: what this command did was not recorded in ${dataDir}: the disk is full\n`,
    });
    expect(system.said).toHaveLength(1);
    expect(existsSync(system.agent())).toBe(action === "install");
  });

  it("does what it was asked and ends well when the database cannot be looked at, and says that it was not recorded", async () => {
    const dataDir = join(commandLine().folder, "circular");
    mkdirSync(dataDir);
    symlinkSync("boros.db", join(dataDir, "boros.db"));
    writeServiceFileOf(dataDir);
    const done = await carryOutService(action, dataDir);
    expect(done.code).toBe(0);
    expect(done.errorOutput).toMatch(
      /^boros: what this command did was not recorded, since the data folder of the service could not be looked at: ELOOP.*\n$/,
    );
    expect(system.said).toHaveLength(1);
    expect(existsSync(system.agent())).toBe(action === "install");
  });

  it("leaves the records that were there before it", async () => {
    const { dataDir } = commandLine();
    await carryOutService("install", dataDir);
    await carryOutService(action, dataDir);
    expect(await recordsIn(dataDir)).toEqual([INSTALLED, action === "install" ? INSTALLED : REMOVED]);
  });
});
