import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LOCK_FILE } from "../../constants.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { stopAll } from "../stop.ts";

const AT_WORK = { pid: 4_000_001, startedAt: "earlier" };

const processes = vi.hoisted(() => ({ starts: new Map<number, string>(), timesAsked: 0 }));
vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  startOf: (pid: number) => {
    processes.timesAsked += 1;
    return Promise.resolve(processes.starts.get(pid));
  },
}));

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-stop-at-work-"));
  writeFileSync(join(dataDir, LOCK_FILE), JSON.stringify(AT_WORK));
  processes.starts.clear();
  processes.starts.set(AT_WORK.pid, AT_WORK.startedAt);
  processes.timesAsked = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

it("a stop tells the boros that works there to end once, and ends only when none works there", async () => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  let ended = false;

  const stopping = stopAll(dataDir).finally(() => {
    ended = true;
  });
  await waitOnTheClockUntil(() => processes.timesAsked > 3);
  expect(ended).toBe(false);
  processes.starts.clear();

  expect(await stopping).toEqual({ worker: true, jobs: 0 });
  expect(kill.mock.calls).toEqual([[AT_WORK.pid, "SIGTERM"]]);
});
