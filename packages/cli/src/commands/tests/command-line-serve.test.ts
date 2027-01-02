import { join } from "node:path";
import { type TestApplication, testApplication, until } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { PROCESS_ENDING } from "../../service/watch.ts";
import {
  BLOG,
  type CommandLineBench,
  ENDED_BADLY,
  ENDED_WELL,
  SHOP,
  TOLD_SETTINGS,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";
import type { TrunkFollowedWhileServing } from "../../updates/self-updates.ts";
import type { PartsOfCommandLine } from "../command-table.ts";
import { chooseTrunkFollowedWhileServing } from "../followed-project.ts";

const benchOfTest = useCommandLineBench();

const URL_SERVED = "http://127.0.0.1:9000";
const LISTENING = ["output", "listening on http://127.0.0.1:9000\n"];
const PACES = [60_000, 300_000, 1_000, { everyMs: 5_000, ending: PROCESS_ENDING }, 3_600_000, 300_000];

const FOLLOWED: TrunkFollowedWhileServing = {
  project: SHOP,
  doctorFlags: ["--data", "/data"],
  rehearsalFlags: ["--data", "/data"],
  runtime: {
    folder: "/runtime",
    git: "git",
    pnpm: "pnpm",
    node: "node",
    timeoutsMs: { take: 1, install: 1, doctor: 1, rehearsal: 1 },
  },
  everyMs: 60_000,
};

function answersOfServing(bench: CommandLineBench): Partial<PartsOfCommandLine> {
  return {
    serve: async () => ({
      url: URL_SERVED,
      passes: () => ({ underWay: undefined, lastEndedAt: undefined, lastIdleAt: undefined }),
      close: async () => {
        bench.calls.push(["serving.close"]);
      },
    }),
  };
}

describe("boros serve", () => {
  it("reads what it is told, opens the installation of all its projects, and serves it", async () => {
    const bench = benchOfTest();
    const access = { tokens: [] };
    const served: TestApplication = testApplication({});
    const words = ["serve", ...bench.ofShop, "--project", bench.blog];
    const done = await bench.carryOut(
      [...words, "--listen", "127.0.0.1:9000", "--access", "who.yaml", "--policy", "policy.yaml"],
      {
        ...answersOfServing(bench),
        loadAccess: () => access,
        chooseTrunkFollowedWhileServing: () => FOLLOWED,
        withPartsOfServing: () => served,
      },
    );
    const asked = {
      command: "serve",
      argument: undefined,
      wordsAfterCommand: [],
      all: false,
      dataDir: bench.dataDir,
      projectFiles: [bench.shop, bench.blog],
      policyFile: "policy.yaml",
      wait: false,
      why: undefined,
      commit: undefined,
      days: undefined,
      json: false,
      rehearse: undefined,
      accessFile: "who.yaml",
      listen: "127.0.0.1:9000",
      tokenName: undefined,
    };
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toStrictEqual([
      ["loadAccess", "who.yaml"],
      ["chooseTrunkFollowedWhileServing", asked, [SHOP, BLOG]],
      ["loadSettings", bench.dataDir, "policy.yaml"],
      [
        "compose",
        {
          dataDir: bench.dataDir,
          project: SHOP,
          others: [BLOG],
          settings: TOLD_SETTINGS,
          listen: "127.0.0.1:9000",
        },
      ],
      ["withPartsOfServing", bench.app, bench.dataDir, "127.0.0.1:9000"],
      ["serve", served, bench.dataDir, access, "127.0.0.1:9000", ...PACES, FOLLOWED],
      ["waitForSignalToStop"],
      LISTENING,
      ["serving.close"],
      ["store.close"],
    ]);
  });

  it("serves at the usual address, for whom the access file of the data folder names, when told no other", async () => {
    const bench = benchOfTest();
    expect(await bench.carryOut(["serve", ...bench.ofShop], answersOfServing(bench))).toEqual(ENDED_WELL);
    expect(bench.calls).toContainEqual(["loadAccess", `${bench.dataDir}/access.yaml`]);
    expect(bench.calls).toContainEqual(["withPartsOfServing", bench.app, bench.dataDir, "127.0.0.1:8787"]);
  });

  it.each([
    ["the folder that --data names, by its whole path", ["--data", "kept/data"], "kept/data"],
    [".boros in the folder boros was started in, with no --data", [], ".boros"],
  ])(
    "serves one project from %s, and hands each part what an option left out stands for",
    async (_what, more, folder) => {
      const bench = benchOfTest();
      const dataDir = `${bench.startInItsOwnFolder()}/${folder}`;
      bench.makeDatabaseIn(dataDir);
      const done = await bench.carryOut(["serve", "--project", bench.shop, ...more], answersOfServing(bench));
      const asked = {
        command: "serve",
        argument: undefined,
        wordsAfterCommand: [],
        all: false,
        dataDir,
        projectFiles: [bench.shop],
        policyFile: undefined,
        wait: false,
        why: undefined,
        commit: undefined,
        days: undefined,
        json: false,
        rehearse: undefined,
        accessFile: `${dataDir}/access.yaml`,
        listen: "127.0.0.1:8787",
        tokenName: undefined,
      };
      expect(done).toEqual(ENDED_WELL);
      expect(bench.calls).toStrictEqual([
        ["loadAccess", `${dataDir}/access.yaml`],
        ["chooseTrunkFollowedWhileServing", asked, [SHOP]],
        ["loadSettings", dataDir, undefined],
        [
          "compose",
          { dataDir, project: SHOP, others: [], settings: TOLD_SETTINGS, listen: "127.0.0.1:8787" },
        ],
        ["withPartsOfServing", bench.app, dataDir, "127.0.0.1:8787"],
        ["serve", bench.app, dataDir, { tokens: [] }, "127.0.0.1:8787", ...PACES, undefined],
        ["waitForSignalToStop"],
        LISTENING,
        ["serving.close"],
        ["store.close"],
      ]);
    },
  );

  it("takes the first of several projects for the project and the rest, in the order given, for the others", async () => {
    const bench = benchOfTest();
    const tea = bench.write("tea.json", { ...BLOG, id: "tea" });
    const words = ["serve", "--project", tea, "--project", bench.shop, "--project", bench.blog];
    const done = await bench.carryOut([...words, "--data", bench.dataDir], answersOfServing(bench));
    expect(done).toEqual(ENDED_WELL);
    expect(bench.calls).toContainEqual([
      "chooseTrunkFollowedWhileServing",
      expect.objectContaining({ projectFiles: [tea, bench.shop, bench.blog] }),
      [{ ...BLOG, id: "tea" }, SHOP, BLOG],
    ]);
    expect(bench.calls).toContainEqual([
      "compose",
      expect.objectContaining({ project: { ...BLOG, id: "tea" }, others: [SHOP, BLOG] }),
    ]);
  });

  it.each([
    [
      "the policy file and the address that are named",
      ["--policy", "/kept/policy.yaml", "--listen", "127.0.0.1:9000"],
      ["--policy", "/kept/policy.yaml"],
      "127.0.0.1:9000",
    ],
    ["no policy file and the usual address when none is named", [], [], "127.0.0.1:8787"],
  ])("follows its trunk with flags that say %s", async (_what, more, flagsOfPolicy, address) => {
    const bench = benchOfTest();
    const own = bench.write("own.json", { ...SHOP, selfUpdate: true });
    const words = ["serve", "--project", own, "--data", bench.dataDir, ...more];
    const answers = { ...answersOfServing(bench), chooseTrunkFollowedWhileServing };
    expect(await bench.carryOut(words, answers)).toEqual(ENDED_WELL);
    const handedToServe = bench.calls.find(([part]) => part === "serve");
    expect(handedToServe?.at(-1)).toMatchObject({
      project: { ...SHOP, selfUpdate: true },
      doctorFlags: [
        ...["--data", bench.dataDir, ...flagsOfPolicy],
        ...["--project", own, "--listen", address],
      ],
    });
  });

  const folderOfThisBoros = join(import.meta.dirname, "../../../../..");
  it.each([
    [
      "the access file that is named",
      ["--access", `${folderOfThisBoros}/who.yaml`],
      `${folderOfThisBoros}/who.yaml`,
    ],
    [
      "the data folder that is named, with the access file in it",
      ["--data", `${folderOfThisBoros}/kept`],
      `${folderOfThisBoros}/kept, ${folderOfThisBoros}/kept/access.yaml`,
    ],
  ])("follows no trunk, and opens nothing, when an update would replace %s", async (_what, named, kept) => {
    const bench = benchOfTest();
    const own = bench.write("own.json", { ...SHOP, selfUpdate: true });
    bench.startInItsOwnFolder();
    const done = await bench.carryOut(["serve", "--project", own, ...named], {
      chooseTrunkFollowedWhileServing,
    });
    expect(done).toEqual({
      ...ENDED_BADLY,
      errorOutput: `boros: this boros cannot follow its own trunk, since each update replaces its folder, ${folderOfThisBoros}, and what the installation keeps is there: ${kept}\n`,
    });
    expect(bench.calls.map(([part]) => part)).toEqual(["loadAccess", "chooseTrunkFollowedWhileServing"]);
  });

  it("waits for the signal before it says where it listens", async () => {
    const bench = benchOfTest();
    await bench.carryOut(["serve", ...bench.ofShop], answersOfServing(bench));
    const order = bench.calls.map(([part]) => part);
    expect(order.slice(order.indexOf("serve"))).toEqual([
      "serve",
      "waitForSignalToStop",
      "output",
      "serving.close",
      "store.close",
    ]);
  });

  it("closes what it serves only once the signal came", async () => {
    const bench = benchOfTest();
    const signal = Promise.withResolvers<void>();
    const ending = bench.carryOut(["serve", ...bench.ofShop], {
      ...answersOfServing(bench),
      waitForSignalToStop: () => signal.promise,
    });
    await until(() => bench.calls.some(([part]) => part === "output"));
    expect(bench.calls.at(-1)).toEqual(LISTENING);
    signal.resolve();
    expect(await ending).toEqual(ENDED_WELL);
    expect(bench.calls.slice(-2)).toEqual([["serving.close"], ["store.close"]]);
  });

  it.each([
    [
      "an address that is none",
      ["--listen", "nowhere"],
      {},
      "The address to listen on is a host and a port, as in 127.0.0.1:8787.",
    ],
    [
      "an access file that cannot be read",
      [],
      {
        loadAccess: () => {
          throw new Error("The access file is wrong.");
        },
      },
      "The access file is wrong.",
    ],
    [
      "a trunk that it cannot follow",
      [],
      {
        chooseTrunkFollowedWhileServing: () => {
          throw new Error("The trunk cannot be followed.");
        },
      },
      "The trunk cannot be followed.",
    ],
  ])("opens nothing when it is told %s", async (_what, more, answers, why) => {
    const bench = benchOfTest();
    const done = await bench.carryOut(["serve", ...more, ...bench.ofShop], answers);
    expect(done).toEqual({ ...ENDED_BADLY, errorOutput: `boros: ${why}\n` });
    const parts = bench.calls.map(([part]) => part);
    for (const opening of ["loadSettings", "compose", "serve", "output"])
      expect(parts).not.toContain(opening);
  });
});
