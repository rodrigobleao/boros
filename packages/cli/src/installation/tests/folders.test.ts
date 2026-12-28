import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backup, restore } from "../../backups/backup.ts";
import { compose } from "../../commands/compose.ts";
import { EXIT_OK } from "../../constants.ts";
import { installTestProject, type TestInstallation } from "../../testing/installation.ts";
import { serviceBench } from "../../testing/service-bench.ts";
import { makeDataFolder } from "../folders.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/** The time that the clock of the application gives when a backup is made. */
const MADE_AT = InstantSchema.parse(Date.UTC(2026, 11, 23, 9));

const modeOf = (folder: string) => statSync(folder).mode & 0o777;

describe("the data folder, whichever command makes it", () => {
  const bench = serviceBench();
  let installed: TestInstallation;
  beforeEach(async () => {
    installed = await installTestProject();
  });
  afterEach(() => installed.remove());

  it("is its owner's only when the service is installed before anything else", () => {
    const dataDir = join(bench.folder, "data");
    expect(existsSync(dataDir)).toBe(false);
    expect(bench.run("install")).toBe(EXIT_OK);
    expect(modeOf(dataDir)).toBe(0o700);
  });

  it(
    "is its owner's only when a token is made before anything else",
    () => {
      expect(existsSync(installed.dataDir)).toBe(false);
      const asked = ["token", "--data", installed.dataDir, "--name", "ana"];
      const made = spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...asked], { cwd: installed.folder });
      expect(made.status).toBe(EXIT_OK);
      expect(modeOf(installed.dataDir)).toBe(0o700);
    },
    TIMEOUT_MS,
  );

  it(
    "is its owner's only when a backup is restored where the folder was lost",
    async () => {
      const copy = join(installed.folder, "backup");
      await compose(installed).store.close();
      await backup(installed.dataDir, [installed.project], copy, MADE_AT);
      rmSync(installed.dataDir, { recursive: true });
      rmSync(installed.project.repository, { recursive: true });

      expect((await restore(copy, installed.dataDir, [installed.project])).problems).toEqual([]);
      expect(modeOf(installed.dataDir)).toBe(0o700);
    },
    TIMEOUT_MS,
  );

  it("makes the missing folders above it as any other folder, not private", () => {
    const plain = join(installed.folder, "plain");
    mkdirSync(plain);
    const team = join(installed.folder, "team");
    const dataDir = join(team, "new", "data");
    makeDataFolder(dataDir);
    expect(modeOf(dataDir)).toBe(0o700);
    expect([modeOf(team), modeOf(join(team, "new"))]).toEqual([modeOf(plain), modeOf(plain)]);
  });

  it("keeps the mode its owner gave it when it is already there", () => {
    mkdirSync(installed.dataDir);
    chmodSync(installed.dataDir, 0o750);
    makeDataFolder(installed.dataDir);
    expect(modeOf(installed.dataDir)).toBe(0o750);
  });
});
