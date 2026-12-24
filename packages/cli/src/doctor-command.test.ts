import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FindingSchema } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { backup } from "./backup.ts";
import { BACKUPS_FOLDER, DATABASE_FILE, USAGE } from "./constants.ts";
import { damageDatabase } from "./testing/damaged-database.ts";
import { installTestProject, TEST_POLICY_FILE, type TestInstallation } from "./testing/installation.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

/** When the backup of a scenario says it was taken. */
const TAKEN_AT = InstantSchema.parse(Date.UTC(2026, 0, 5, 9));

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(join(installed.folder, "project.json"), JSON.stringify(installed.project));
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
  // The service of whoever runs the tests is none of this installation's: it gets a home of its own.
  mkdirSync(join(installed.folder, "home"));
});
afterEach(() => installed.remove());

const USUAL = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
    env: { ...process.env, HOME: join(installed.folder, "home") },
  });
}

/** The mark and the name at the start of each line of a finding: what was looked at, and how it is. */
function marked(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => /^(ok|WRONG|--) /.test(line))
    .map((line) => line.slice(0, 35).trimEnd());
}

const ALL_OK = [
  "ok     project file (shop)",
  "ok     policy file",
  "ok     node",
  "ok     installation",
  "ok     git",
  "ok     repository (shop)",
  "--     remote (shop)",
  "--     data folder",
  "--     database",
  "--     backups",
  "ok     lock",
  "ok     runtime scripted",
  "--     sandbox",
  "--     container (shop)",
  "--     GitHub (shop)",
  "--     notices (shop)",
  "--     service",
];

describe("boros doctor, from the command line", () => {
  it(
    "finds everything that an installation with the scripted runtime needs, ends with 0, and changes nothing",
    () => {
      const before = readdirSync(installed.folder, { recursive: true }).sort();
      const result = boros("doctor", ...USUAL);

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(marked(result.stdout)).toEqual(ALL_OK);
      expect(result.stdout).toMatch(
        /\n\n17 looked at: 8 ok, 0 wrong, 9 absent\. boros has what it needs here\.\n$/,
      );
      expect(result.stdout).toContain(
        "ok     repository (shop)            The repository is there and holds the trunk main.\n",
      );
      expect(readdirSync(installed.folder, { recursive: true }).sort()).toEqual(before);
      expect(existsSync(installed.dataDir)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "says that a project file is broken, still looks at what needs no project, and fails",
    () => {
      writeFileSync(join(installed.folder, "project.json"), '{ "id": "shop", ');
      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(marked(result.stdout)).toEqual([
        "WRONG  project file",
        "ok     policy file",
        "ok     node",
        "ok     installation",
        "ok     git",
        "--     data folder",
        "--     database",
        "--     backups",
        "ok     lock",
        "ok     runtime scripted",
        "--     sandbox",
        "--     service",
      ]);
      expect(result.stdout).toContain("The project file is not a JSON document.");
      expect(result.stdout).toContain(`       at: ${join(realpathSync(installed.folder), "project.json")}\n`);
      expect(result.stdout).toMatch(
        /1 wrong, 5 absent\. boros cannot work here until what is WRONG is put right\.\n$/,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "says that a project file is missing, and that one is needed when none is named",
    () => {
      const missing = boros(
        "doctor",
        "--project",
        "nowhere.json",
        "--data",
        "data",
        "--policy",
        "policy.yaml",
      );
      expect(missing.status).toBe(1);
      expect(missing.stdout).toContain(
        "WRONG  project file                 The project file cannot be read.",
      );

      const none = boros("doctor", "--data", "data", "--policy", "policy.yaml");
      expect(none.status).toBe(1);
      expect(none.stderr).toBe("");
      expect(none.stdout).toContain("No project file was named, and boros works on a project.");
      expect(none.stdout).toContain("       do: Name one with --project <project.json>.");
    },
    TIMEOUT_MS,
  );

  it(
    "says how to make a repository that is missing",
    () => {
      rmSync(installed.project.repository, { recursive: true });
      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) => line.replace("ok     repository", "WRONG  repository")),
      );
      expect(result.stdout).toContain("The repository of the project is not there.");
      expect(result.stdout).toContain("       do: A project that names no remote needs a bare repository");
    },
    TIMEOUT_MS,
  );

  it(
    "refuses the database of a newer boros, and leaves it as it is",
    () => {
      mkdirSync(installed.dataDir);
      const database = new DatabaseSync(join(installed.dataDir, "boros.db"));
      database.exec("pragma user_version = 99;");
      database.close();
      const before = readdirSync(installed.dataDir);

      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) =>
          line
            .replace("--     database", "WRONG  database")
            .replace("--     data folder", "ok     data folder"),
        ),
      );
      expect(result.stdout).toMatch(
        /The database is at version 99, and this boros knows version \d+: a newer boros made it/,
      );
      expect(result.stdout).toContain(
        "ok     data folder                  The data folder is there and can be written.",
      );
      expect(readdirSync(installed.dataDir)).toEqual(before);
    },
    TIMEOUT_MS,
  );

  it(
    "says when the newest backup in the data folder was taken",
    async () => {
      mkdirSync(installed.dataDir);
      new SqliteStore(join(installed.dataDir, DATABASE_FILE)).close();
      await backup(installed.dataDir, [], join(installed.dataDir, BACKUPS_FOLDER, "first"), TAKEN_AT);

      const result = boros("doctor", ...USUAL);

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) => line.replace(/^-- {5}(data folder|database|backups)$/, "ok     $1")),
      );
      expect(result.stdout).toContain(
        "ok     backups                      The newest backup of the database was taken at 2026-01-05T09:00:00.000Z; the folder keeps 1 backup.\n",
      );
      expect(result.stdout).toContain(
        "ok     database                     The database is whole and opens at version",
      );
    },
    TIMEOUT_MS,
  );

  it(
    "says that a damaged database is not whole, and fails",
    () => {
      mkdirSync(installed.dataDir);
      const path = join(installed.dataDir, DATABASE_FILE);
      new SqliteStore(path).close();
      damageDatabase(path);

      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) =>
          line
            .replace("--     database", "WRONG  database")
            .replace("--     data folder", "ok     data folder"),
        ),
      );
      expect(result.stdout).toContain(
        "WRONG  database                     The database is not whole: SQLite's quick_check finds pages of it damaged.",
      );
      expect(result.stdout).toContain(
        "       do: Move this file away, and put the newest backup in place with `boros restore`.",
      );
      expect(result.stdout).toMatch(
        /1 wrong, .*boros cannot work here until what is WRONG is put right\.\n$/,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "gives the list as data with --json, in the same order, with the paths that only the command line shows",
    () => {
      const result = boros("doctor", ...USUAL, "--json");
      const output = z
        .strictObject({ canWork: z.boolean(), findings: z.array(FindingSchema) })
        .parse(JSON.parse(result.stdout));

      expect(result.status).toBe(0);
      expect(output.canWork).toBe(true);
      const shown = output.findings.map((finding) => {
        const mark = { ok: "ok", wrong: "WRONG", absent: "--" }[finding.status];
        return `${mark.padEnd(7)}${finding.name}${finding.project ? ` (${finding.project})` : ""}`;
      });
      expect(shown).toEqual(ALL_OK);
      expect(output.findings.find((finding) => finding.name === "repository")?.where).toBe(
        installed.project.repository,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "looks at several projects at once, each under its own name",
    () => {
      const blog = { ...installed.project, id: "blog", repository: join(installed.folder, "blog.git") };
      writeFileSync(join(installed.folder, "blog.json"), JSON.stringify(blog));
      const result = boros("doctor", ...USUAL, "--project", "blog.json");

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        expect.arrayContaining(["ok     repository (shop)", "WRONG  repository (blog)"]),
      );
    },
    TIMEOUT_MS,
  );

  it("is in the usage text, which says that it changes nothing", () => {
    const told = USAGE.replace(/\s+/g, " ");
    expect(USAGE).toMatch(/^ {2}doctor \[--json\] {9}look at this machine/m);
    expect(told).toContain(
      "doctor [--json] look at this machine and this installation, and say of each part whether boros has what it needs there and what to do about what is wrong; it changes nothing, spends nothing, and ends with 0 when nothing is wrong; --project may be given several times, or not at all",
    );
  });
});
