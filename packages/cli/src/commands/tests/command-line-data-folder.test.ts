import { expect, it } from "vitest";
import { TroublesSaidOnce } from "../../shared/troubles.ts";
import {
  type Call,
  type CommandLineBench,
  ENDED_BADLY,
  ENDED_WELL,
  SHOP,
  TOLD_SETTINGS,
  useCommandLineBench,
} from "../../testing/command-line-bench.ts";

const benchOfTest = useCommandLineBench();

type CallsThatTakeDataFolder = (bench: CommandLineBench, dataDir: string) => Call[];

const COMMANDS_THAT_TAKE_DATA_FOLDER: [words: string[], expected: CallsThatTakeDataFolder][] = [
  [
    ["run"],
    ({ app }, dataDir) => [
      ["loadSettings", dataDir, undefined],
      ["compose", { dataDir, project: SHOP, others: [], settings: TOLD_SETTINGS, listen: "127.0.0.1:8787" }],
      ["workUntilToldToStop", app, dataDir, false, expect.any(Promise)],
    ],
  ],
  [["stop"], (_bench, dataDir) => [["stopAll", dataDir, expect.any(TroublesSaidOnce)]]],
  [["backup", "/out"], (_bench, dataDir) => [["backup", dataDir, [SHOP], "/out", 1_000]]],
  [["restore", "/out"], (_bench, dataDir) => [["restore", "/out", dataDir, [SHOP]]]],
  [
    ["token", "--name", "ana"],
    (_bench, dataDir) => [
      ["makeDataFolder", dataDir],
      ["addToken", `${dataDir}/access.yaml`, { name: "ana", days: undefined }, { now: expect.any(Function) }],
    ],
  ],
];

const COMMANDS_TOLD_EVERY_OPTION: [words: string[], expected: CallsThatTakeDataFolder][] = [
  [
    ["put-back"],
    ({ app }, dataDir) => [
      ["putRuntimeBack", app, expect.objectContaining({ dataDir }), expect.any(Function)],
    ],
  ],
  [
    ["doctor"],
    (_bench, dataDir) => [
      [
        "doctor",
        expect.objectContaining({ dataDir, accessFile: `${dataDir}/access.yaml` }),
        expect.any(Function),
      ],
    ],
  ],
  [
    ["service", "install"],
    (_bench, dataDir) => [
      [
        "service",
        "install",
        expect.objectContaining({ dataDir, accessFile: `${dataDir}/access.yaml` }),
        expect.anything(),
      ],
    ],
  ],
];

it.each([...COMMANDS_THAT_TAKE_DATA_FOLDER, ...COMMANDS_TOLD_EVERY_OPTION])(
  "hands each part of %j the whole path of the folder that --data names from where boros was started",
  async (words, callsExpected) => {
    const bench = benchOfTest();
    const dataDir = `${bench.startInItsOwnFolder()}/kept/data`;
    bench.makeDatabaseIn(dataDir);
    const done = await bench.carryOut([...words, "--project", bench.shop, "--data", "kept/data"]);
    expect(done).toEqual(ENDED_WELL);
    for (const call of callsExpected(bench, dataDir)) expect(bench.calls).toContainEqual(call);
  },
);

it.each(COMMANDS_THAT_TAKE_DATA_FOLDER)(
  "hands each part of %j the folder .boros where boros was started when --data is left out",
  async (words, callsExpected) => {
    const bench = benchOfTest();
    const dataDir = `${bench.startInItsOwnFolder()}/.boros`;
    bench.makeDatabaseIn(dataDir);
    expect(await bench.carryOut([...words, "--project", bench.shop])).toEqual(ENDED_WELL);
    for (const call of callsExpected(bench, dataDir)) expect(bench.calls).toContainEqual(call);
  },
);

it("looks for the installation in .boros where boros was started when --data is left out", async () => {
  const bench = benchOfTest();
  const startedIn = bench.startInItsOwnFolder();
  expect(await bench.carryOut(["status", "--project", bench.shop])).toEqual({
    ...ENDED_BADLY,
    errorOutput: `boros: ${startedIn}/.boros holds no boros database; name the folder of the installation with --data <folder>\n`,
  });
  expect(bench.calls).toEqual([]);
});
