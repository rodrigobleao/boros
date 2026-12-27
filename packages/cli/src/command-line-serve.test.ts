import { type TestApplication, testApplication, until } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import type { PartsOfCommandLine } from "./command-table.ts";
import type { TrunkFollowedWhileServing } from "./self-updates.ts";
import {
  BLOG,
  type CommandLineBench,
  ENDED_BADLY,
  ENDED_WELL,
  SHOP,
  TOLD_SETTINGS,
  useCommandLineBench,
} from "./testing/command-line-bench.ts";
import { SERVING_WATCH } from "./watch.ts";

const benchOfTest = useCommandLineBench();

const URL_SERVED = "http://127.0.0.1:9000";
const LISTENING = ["output", "listening on http://127.0.0.1:9000\n"];

const FOLLOWED: TrunkFollowedWhileServing = {
  project: SHOP,
  doctorFlags: ["--data", "/data"],
  runtime: {
    folder: "/runtime",
    git: "git",
    pnpm: "pnpm",
    node: "node",
    timeoutsMs: { take: 1, install: 1, doctor: 1 },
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
    const paces = [60_000, 3_600_000, 1_000, SERVING_WATCH, 3_600_000];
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
      ["serve", served, bench.dataDir, access, "127.0.0.1:9000", ...paces, FOLLOWED],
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
