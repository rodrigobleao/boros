import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordMoveOfRuntime } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DATABASE_FILE, EXIT_OK } from "../../constants.ts";
import { TEST_POLICY_FILE } from "../../testing/installation.ts";
import { type PutBackBench, preparePutBackIn } from "../../testing/put-backs.ts";
import { openUpdateBench, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";
import type { RuntimeOfBoros } from "../self-updates.ts";

vi.setConfig({ testTimeout: 60_000 });

const ofThisBoros = vi.hoisted((): { runtime?: RuntimeOfBoros } => ({}));
vi.mock("../self-updates.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../self-updates.ts")>()),
  get RUNTIME_OF_THIS_BOROS() {
    return ofThisBoros.runtime;
  },
}));

const argumentsOfTests = process.argv;

let bench: UpdateBench;
let putBacks: PutBackBench;
beforeEach(async () => {
  bench = await openUpdateBench();
  ofThisBoros.runtime = bench.runtime;
  putBacks = preparePutBackIn(bench);
});
afterEach(() => {
  process.argv = argumentsOfTests;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  bench.remove();
});

it("boros put-back, from the command line, restores the version before and prints which runs from now on", async () => {
  const { root, runtime, running, project } = bench;
  const projectFile = join(root, "shop.json");
  const policyFile = join(root, "policy.yaml");
  const { dataDir } = putBacks.given;
  writeFileSync(projectFile, JSON.stringify(project));
  writeFileSync(policyFile, TEST_POLICY_FILE);
  const taken = await putBacks.moveRuntime("new\n");
  const store = new SqliteStore(join(dataDir, DATABASE_FILE));
  await recordMoveOfRuntime({ store }, { left: running, taken, at: InstantSchema.parse(1) });
  store.close();
  const printed: unknown[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    printed.push(text);
    return true;
  });
  const flags = ["--project", projectFile, "--data", dataDir, "--policy", policyFile];
  process.argv = [process.execPath, "boros", "put-back", ...flags];

  await import("../../main.ts");

  expect(printed).toEqual([
    `commit ${running.slice(0, 10)} runs from now on, in ${runtime.folder}\n`,
    `commit ${taken.slice(0, 10)} was given up: it is not tried again, while a newer commit of the trunk is\n`,
    "the service starts boros again by itself: a boros that was started by hand has to be started again by hand\n",
  ]);
  expect(process.exitCode).toBe(EXIT_OK);
  expect(commitOf(runtime.folder)).toBe(running);
  expect(commitOf(putBacks.discarded)).toBe(taken);
});
