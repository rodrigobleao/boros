import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { handClock, TEST_POLICY, testApplication } from "@boros/application/testing";
import { MS_PER_DAY, PolicySchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOCK } from "./compose.ts";
import { BACKUPS_FOLDER, DATABASE_FILE } from "./constants.ts";
import { backupsOf, DailyBackups } from "./daily-backups.ts";
import { type Serving, serve } from "./serve.ts";

/** How often a test looks whether something happened, and how many times before it gives up. */
const POLL_MS = 10;
const POLLS = 500;

const access = { tokens: [] };

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-"));
  new SqliteStore(join(dataDir, DATABASE_FILE)).close();
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function until(holds: () => boolean): Promise<void> {
  for (let poll = 0; poll < POLLS && !holds(); poll++) await sleep(POLL_MS);
  expect(holds()).toBe(true);
}

describe("a boros that serves", () => {
  it("backs up its database by itself, into the folder of backups of its data folder", async () => {
    serving = await serve(testApplication({ clock: CLOCK }), dataDir, access, "127.0.0.1:0");
    // A backup that is due makes its folder as soon as serving starts, before its first wait.
    expect(existsSync(join(dataDir, BACKUPS_FOLDER))).toBe(true);

    await until(() => backupsOf(dataDir).length === 1);

    // The next look is an hour away: with no backup left, a look that came sooner would take one.
    rmSync(join(dataDir, BACKUPS_FOLDER), { recursive: true });
    await sleep(10 * POLL_MS);
    expect(existsSync(join(dataDir, BACKUPS_FOLDER))).toBe(false);
  });

  it("keeps as many backups as the policy says", async () => {
    const yesterday = handClock(Date.now() - MS_PER_DAY);
    await new DailyBackups(testApplication({ clock: yesterday }), dataDir, 1).backUp();
    expect(backupsOf(dataDir)).toHaveLength(1);
    const policy = PolicySchema.parse({ ...TEST_POLICY, backup: { keepCount: 1 } });
    serving = await serve(testApplication({ clock: CLOCK, policy }), dataDir, access, "127.0.0.1:0");

    // The backup of yesterday is gone once today's is taken.
    const today = () => backupsOf(dataDir).map(({ madeAtMs }) => madeAtMs > yesterday.now());
    await until(() => today().join() === "true");
  });

  it("looks no more whether a backup is due once it is closed", async () => {
    const app = testApplication({ clock: CLOCK });
    const open = await serve(
      app,
      dataDir,
      access,
      "127.0.0.1:0",
      undefined,
      undefined,
      undefined,
      undefined,
      POLL_MS,
    );
    serving = open;
    await until(() => backupsOf(dataDir).length === 1);

    await open.close();
    serving = undefined;
    // With no backup left, a look that still came would take one.
    rmSync(join(dataDir, BACKUPS_FOLDER), { recursive: true });
    await sleep(10 * POLL_MS);
    expect(existsSync(join(dataDir, BACKUPS_FOLDER))).toBe(false);
  });

  it("backs up nothing when the policy keeps no backup", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, backup: { keepCount: 0 } });
    serving = await serve(testApplication({ clock: CLOCK, policy }), dataDir, access, "127.0.0.1:0");

    // Had a backup been started, its folder would be there already, as the case above shows.
    expect(existsSync(join(dataDir, BACKUPS_FOLDER))).toBe(false);
  });
});
