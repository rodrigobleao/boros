import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectJob, nodeJob, reapJob, startJob } from "@boros/jobs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandGates } from "../command-gates.ts";
import { letOwnerRemoveFolder } from "../gate-folder.ts";
import { gateOfNode, makeTemporaryFolder, roundOfGates } from "../testing/rounds-of-gates.ts";
import { leaveTemporaryFolderOf, makeShortTemporaryFolder } from "../testing/temporary-folders.ts";

const lookThatTakesEveryGateForGone = vi.hoisted(() => async () => false);
vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  isUnderWay: lookThatTakesEveryGateForGone,
}));

const LASTING_JOB = fileURLToPath(new URL("../testing/lasting-job.ts", import.meta.url));

let folder = "";
let temporary = "";
let folderOfLivingGate = "";
beforeEach(() => {
  folder = makeTemporaryFolder();
  temporary = makeShortTemporaryFolder();
  vi.stubEnv("TMPDIR", temporary);
});
afterEach(async () => {
  await reapJob(folderOfLivingGate);
  vi.unstubAllEnvs();
  for (const each of [folder, temporary]) {
    letOwnerRemoveFolder(each);
    rmSync(each, { recursive: true, force: true });
  }
});

it("the temporary folder of a gate that a look took for gone stays while the gate lives, which goes on, and goes once it ended", async () => {
  const gates = new CommandGates(join(folder, "evidence"), { slowestPollMs: 50 });
  const request = roundOfGates(folder, [gateOfNode("0")]);
  folderOfLivingGate = join(gates.folderOf(request.ref), "1-old");
  await startJob(folderOfLivingGate, nodeJob(LASTING_JOB, [folderOfLivingGate]));
  const temporaryFolder = leaveTemporaryFolderOf(folderOfLivingGate);

  expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
  expect(existsSync(temporaryFolder)).toBe(true);
  expect(await inspectJob(folderOfLivingGate)).toMatchObject({ state: "running" });
  expect(readdirSync(folderOfLivingGate)).not.toContain("lost.json");

  await reapJob(folderOfLivingGate);
  expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
  expect(existsSync(temporaryFolder)).toBe(false);
});
