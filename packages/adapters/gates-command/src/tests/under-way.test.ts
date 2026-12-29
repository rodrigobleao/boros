import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeJob, reapJob, startJob } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandGates } from "../command-gates.ts";

const LASTING_JOB = fileURLToPath(new URL("../testing/lasting-job.ts", import.meta.url));

let evidence = "";
const started: string[] = [];
beforeEach(() => {
  evidence = mkdtempSync(join(tmpdir(), "boros-gates-under-way-"));
});
afterEach(async () => {
  await Promise.all(started.splice(0).map(reapJob));
  rmSync(evidence, { recursive: true, force: true });
});

async function startLastingJobsIn(...names: string[]): Promise<void> {
  const folders = names.map((name) => join(evidence, name));
  started.push(...folders);
  await Promise.all(folders.map((folder) => startJob(folder, nodeJob(LASTING_JOB, [folder]))));
}

describe("the rounds that have a gate under way", () => {
  it("are each told once, however many of their gates are under way", async () => {
    await startLastingJobsIn(
      "stream-1/round-1/1-lint",
      "stream-1/round-1/2-tests",
      "stream-1/round-2/1-lint",
    );

    const rounds = await new CommandGates(evidence).underWay();

    expect(rounds.sort((one, other) => one.id.localeCompare(other.id))).toEqual([
      { stream: "stream-1", id: "round-1" },
      { stream: "stream-1", id: "round-2" },
    ]);
  });

  it("leave out a job in a folder whose names are not a stream and a round", async () => {
    await startLastingJobsIn(
      "stream-1/round-1/1-lint",
      "not a stream/round-1/1-lint",
      "stream-1/not a round/1-lint",
    );

    expect(await new CommandGates(evidence).underWay()).toEqual([{ stream: "stream-1", id: "round-1" }]);
  });
});
