import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunReport } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { nodeJob, RESULT_FILE } from "@boros/jobs";
import { NO_USAGE } from "@boros/kernel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

const pauseFor = vi.hoisted(() => vi.fn<(ms: number) => Promise<void>>());
vi.mock("node:timers/promises", () => ({ setTimeout: pauseFor }));

const SLOWEST_POLL_MS = 30;
const REPORT: RunReport = { ending: { kind: "failed", why: "The run was stopped." }, usage: NO_USAGE };

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-pauses-between-looks-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("looks at a run that it waits for with pauses that grow up to the longest it was given, and no longer", async () => {
  const runtime = new ProcessRuntime(root, (dir) => nodeJob("never-started.ts", [dir]), SLOWEST_POLL_MS);
  const { run } = runRequest({ path: root });
  const folder = runtime.folderOfRun(run);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "spawned"), JSON.stringify("a start that has not named itself"));
  pauseFor.mockImplementation(async () => {
    if (pauseFor.mock.calls.length === 4) writeFileSync(join(folder, RESULT_FILE), JSON.stringify(REPORT));
  });

  expect(await runtime.resume(run)).toEqual(REPORT);
  expect(pauseFor.mock.calls).toEqual([[20], [30], [30], [30]]);
});
