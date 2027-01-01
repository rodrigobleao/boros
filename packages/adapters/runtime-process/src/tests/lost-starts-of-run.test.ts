import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runRequest } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { leaveFolderOfLostJob } from "@boros/jobs/testing";
import { afterAll, describe, expect, it } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

const root = mkdtempSync(join(tmpdir(), "boros-lost-starts-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const RUNNER = fileURLToPath(new URL("../testing/runner.ts", import.meta.url));
const POLL_MS = 50;

const runtime = new ProcessRuntime(join(root, "runs"), (dir) => nodeJob(RUNNER, [dir]), POLL_MS);

describe("the lost starts of a run, read from its folder", () => {
  it("are told by a boros started after, with the files that the killed runner left in the workspace", async () => {
    const path = join(root, "run-1");
    mkdirSync(path);
    const request = runRequest({ path, id: "run-1", instructions: "count die" });
    await expect(runtime.start(request)).rejects.toThrow("ended without a report");

    const startedAgain = new ProcessRuntime(join(root, "runs"), (dir) => nodeJob(RUNNER, [dir]), POLL_MS);
    expect(await startedAgain.listLostStarts(request.run)).toMatchObject([
      { ending: { kind: "signal", signal: "SIGKILL" } },
    ]);
    expect(readFileSync(join(path, "count.txt"), "utf8")).toBe("x");
  });

  it("are all that is kept of each, without a start of another run", async () => {
    const { run } = runRequest({ path: root, id: "run-2" });
    leaveFolderOfLostJob(runtime.folderOfRun(run), { start: "5f0c", ending: { kind: "ended_by_boros" } });
    expect((await runtime.listLostStarts(run)).map(({ ending }) => ending)).toEqual([
      { kind: "ended_by_boros" },
    ]);
  });

  it("are one that is not known in a folder where an older boros left a run that died", async () => {
    const { run } = runRequest({ path: root, id: "run-3" });
    const folder = runtime.folderOfRun(run);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "job.json"), JSON.stringify({ pid: 1, startedAt: "a start that never was" }));
    expect((await runtime.listLostStarts(run)).map(({ ending }) => ending)).toEqual([{ kind: "not_known" }]);
  });
});
