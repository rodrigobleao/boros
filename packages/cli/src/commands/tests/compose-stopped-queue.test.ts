import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectConfigSchema, type QueueStop, QueueStopSchema, runUntilIdle } from "@boros/application";
import { MS_PER_DAY } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REHEARSAL_LOCK_FILE } from "../../constants.ts";
import { makeDataFolder } from "../../installation/folders.ts";
import { installTestProject, type TestInstallation } from "../../testing/installation.ts";
import { compose } from "../compose.ts";

const DOCTOR = { pid: 4_000_001, startedAt: "earlier" };
const { living } = vi.hoisted(() => ({ living: new Map<number, string>() }));

vi.mock("@boros/jobs", async (actual) => ({
  ...(await actual<object>()),
  ownStart: () => "now",
  startOf: (pid: number) => Promise.resolve(living.get(pid)),
}));

let installed: TestInstallation;
beforeEach(async () => {
  living.clear();
  installed = await installTestProject();
});
afterEach(() => installed.remove());

async function workOnStoppedQueue(): Promise<readonly QueueStop[]> {
  const project = ProjectConfigSchema.parse({ ...installed.project, gates: [] });
  const app = compose({ ...installed, project });
  const origin = { organization: project.organization, project: project.id };
  const stop = QueueStopSchema.parse({
    ...origin,
    id: "stop-1",
    gate: "check",
    firstLines: "Aborted",
    streams: ["sell-books", "sell-maps"],
    since: Date.now() - MS_PER_DAY,
  });
  try {
    await app.store.transaction((tx) => tx.recordQueueStop(stop));
    await runUntilIdle(app);
    return await app.store.transaction((tx) => tx.queueStopsOf(origin));
  } finally {
    await app.store.close();
  }
}

describe("a queue that is stopped, once the adapters are put together", () => {
  it("goes on when its trunk has nothing to refuse, and gives the lock of a rehearsal back", async () => {
    const [stop] = await workOnStoppedQueue();
    expect(stop?.ended?.resumed).toEqual([]);
    expect(existsSync(join(installed.dataDir, REHEARSAL_LOCK_FILE))).toBe(false);
  });

  it("stays stopped until the next pace while a doctor in another process holds the lock of a rehearsal", async () => {
    living.set(DOCTOR.pid, DOCTOR.startedAt);
    makeDataFolder(installed.dataDir);
    writeFileSync(join(installed.dataDir, REHEARSAL_LOCK_FILE), JSON.stringify(DOCTOR));
    const [stop] = await workOnStoppedQueue();
    expect(stop?.ended).toBeUndefined();
    expect(stop?.lastRehearsalNotPassedAt).toBeGreaterThan(stop?.since ?? 0);
    expect(existsSync(join(installed.dataDir, REHEARSAL_LOCK_FILE))).toBe(true);
  });
});
