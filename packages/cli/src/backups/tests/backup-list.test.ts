import { copyFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compose } from "../../commands/compose.ts";
import { installTestProject, type TestInstallation } from "../../testing/installation.ts";
import { backup, type Manifest, rehearse, restore } from "../backup.ts";

/** These tests run real git and a real database. Each one may take a few seconds. */
const TIMEOUT_MS = 60_000;

/** The time that the clock of the application gives when a backup is made. */
const MADE_AT = InstantSchema.parse(Date.UTC(2026, 11, 23, 9));

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => installed.remove());

const trunks = { shop: "main" };
const copyAt = () => join(installed.folder, "backup");

/** Backs up an installation, then loses its data folder and its repository, as a restore finds them. */
async function backupThenLoseTheInstallation(): Promise<Manifest> {
  await compose(installed).store.close();
  const manifest = await backup(installed.dataDir, [installed.project], copyAt(), MADE_AT);
  rmSync(installed.dataDir, { recursive: true, force: true });
  rmSync(installed.project.repository, { recursive: true, force: true });
  return manifest;
}

/** Writes a forged list over the one of the backup: its rehearsal refuses it, and so does a restore, which puts nothing in place. */
async function expectListRefused(forged: object, refusal: RegExp): Promise<void> {
  writeFileSync(join(copyAt(), "backup.json"), JSON.stringify(forged));
  await expect(rehearse(copyAt(), trunks)).rejects.toThrow(refusal);
  await expect(restore(copyAt(), installed.dataDir, [installed.project])).rejects.toThrow(refusal);
  expect(existsSync(installed.dataDir)).toBe(false);
  expect(existsSync(installed.project.repository)).toBe(false);
}

describe("the list of a backup", () => {
  it(
    "is refused when it names a repository by a path, even a path to the very bundle",
    async () => {
      const manifest = await backupThenLoseTheInstallation();
      const elsewhere = join(installed.folder, "elsewhere.bundle");
      copyFileSync(join(copyAt(), "shop.bundle"), elsewhere);
      for (const file of ["../elsewhere.bundle", elsewhere, "..\\elsewhere.bundle"]) {
        const repositories = manifest.repositories.map((each) => ({ ...each, file }));
        await expectListRefused(
          { ...manifest, repositories },
          /^The list of the backup in .+ is refused:\n✖ a file of a backup is named by its bare file name, not by a path\n {2}→ at repositories\[0\]\.file$/,
        );
      }
    },
    TIMEOUT_MS,
  );

  it(
    "is refused when it names the database by a path, by a folder, or by nothing",
    async () => {
      const manifest = await backupThenLoseTheInstallation();
      const elsewhere = join(installed.folder, "elsewhere.db");
      copyFileSync(join(copyAt(), "boros.db"), elsewhere);
      for (const file of ["../elsewhere.db", elsewhere, ".", "..", ""]) {
        await expectListRefused(
          { ...manifest, database: { ...manifest.database, file } },
          /^The list of the backup in .+ is refused:\n✖ a file of a backup is named by its bare file name, not by a path\n {2}→ at database\.file$/,
        );
      }
    },
    TIMEOUT_MS,
  );

  it(
    "is refused when the project of a repository is not a project id",
    async () => {
      const manifest = await backupThenLoseTheInstallation();
      for (const project of ["shop/elsewhere", ".."]) {
        const repositories = manifest.repositories.map((each) => ({ ...each, project }));
        await expectListRefused(
          { ...manifest, repositories },
          /^The list of the backup in .+ is refused:\n✖ .+\n {2}→ at repositories\[0\]\.project$/,
        );
      }
    },
    TIMEOUT_MS,
  );
});
