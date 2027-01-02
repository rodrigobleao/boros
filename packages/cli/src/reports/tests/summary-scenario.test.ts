import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPORT_DAYS_RULE, WorkSummarySchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_OK, EXIT_USAGE } from "../../constants.ts";
import {
  installTestProject,
  requestOf,
  startInstallation,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../../testing/installation.ts";

/** These tests run the command line itself, with real git and a real database. Each run takes seconds. */
const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];
const DAY_MS = 86_400_000;

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });

/** How long the window of a summary is, read from its first line. */
function windowOf(firstLine: string | undefined): number {
  const [, since, until] = /^summary of (\S+) to (\S+)$/.exec(firstLine ?? "") ?? [];
  return Date.parse(until ?? "") - Date.parse(since ?? "");
}

describe("the summary of a project, asked of the command line", () => {
  it(
    "covers the last day unless it is told how many, and lists what reached the trunk",
    () => {
      writeFileSync(join(installed.folder, "books.json"), JSON.stringify(books));
      expect(boros("submit", "books.json", ...withProject).status).toBe(EXIT_OK);
      expect(boros("run", ...withProject).status).toBe(EXIT_OK);

      const day = boros("summary", ...withProject);
      expect(day.status).toBe(EXIT_OK);
      expect(day.stderr).toBe("");
      const lines = day.stdout.trimEnd().split("\n");
      expect(windowOf(lines[0])).toBe(DAY_MS);
      expect(lines[1]).toBe("waiting for you: nothing");
      expect(lines[2]).toBe("signals: none");
      expect(lines.slice(3, 5)).toEqual(["weekly readings: none", "daily readings: none"]);
      expect(lines[5]).toBe("reached the trunk:");
      expect(lines[6]).toMatch(
        /^ {2}books \(Sell books in the shop\.\) {2}commit [0-9a-f]{10}, trunk not read after it$/,
      );
      expect(lines.at(-1)).toMatch(/^consumed: .* in 1 sessions$/);

      const week = boros("summary", "--days", "7", ...withProject);
      expect(windowOf(week.stdout.split("\n")[0])).toBe(7 * DAY_MS);
    },
    TIMEOUT_MS,
  );

  it(
    "answers one line of JSON for a program when it is asked to",
    () => {
      startInstallation(installed);
      const asked = boros("summary", "--json", "--days", "2", ...withProject);
      expect(asked.status).toBe(EXIT_OK);
      expect(asked.stdout.trimEnd().split("\n")).toHaveLength(1);
      const summary = WorkSummarySchema.parse(JSON.parse(asked.stdout));
      expect(summary.window.until - summary.window.since).toBe(2 * DAY_MS);
      expect(summary.merged).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "says in one sentence, and with no usage, that the number of days is none that makes sense",
    () => {
      for (const days of ["0", "-1", "soon", "0.5"]) {
        const asked = boros("summary", `--days=${days}`, ...withProject);
        expect(asked.status, days).toBe(EXIT_USAGE);
        expect(asked.stdout).toBe("");
        expect(asked.stderr, days).toBe(`boros: days: ${REPORT_DAYS_RULE}\n`);
      }
    },
    TIMEOUT_MS,
  );
});
