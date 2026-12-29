import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { EXIT_OK } from "../../constants.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../../testing/installation.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(join(installed.folder, "project.json"), JSON.stringify(installed.project));
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
  const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });
  writeFileSync(join(installed.folder, "request.json"), JSON.stringify(books));
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

describe("boros backup, from the command line", () => {
  it(
    "backs up the database with the repository of the project, at the time of the clock, and says its version",
    () => {
      expect(boros("submit", "request.json", ...withProject).status).toBe(EXIT_OK);
      const asked = Date.now();
      const made = boros("backup", "out", ...withProject);
      expect(made.stderr).toBe("");
      expect(made.status).toBe(EXIT_OK);
      expect(made.stdout).toMatch(/^backed up 1 streams and [0-9]+ events to /);
      const manifest = z
        .object({
          boros: z.string(),
          madeAt: z.iso.datetime(),
          repositories: z.array(z.object({ project: z.string() })),
        })
        .parse(JSON.parse(readFileSync(join(installed.folder, "out", "backup.json"), "utf8")));
      expect(manifest.boros).toBe("0.6.0-alpha.1");
      expect(Date.parse(manifest.madeAt)).toBeGreaterThanOrEqual(asked);
      expect(Date.parse(manifest.madeAt)).toBeLessThanOrEqual(Date.now());
      // The command bundles the repository of the project too, as the backups of serve do not.
      expect(manifest.repositories.map(({ project }) => project)).toEqual([installed.project.id]);
    },
    TIMEOUT_MS,
  );
});
