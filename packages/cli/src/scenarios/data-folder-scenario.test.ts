import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { FindingSchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { DATABASE_FILE, EXIT_FAILED, EXIT_OK, EXIT_USAGE } from "../constants.ts";
import {
  installTestProject,
  requestOf,
  startInstallation,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";

const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
  writeFileSync(
    join(installed.folder, "project.json"),
    JSON.stringify({ ...installed.project, repository: "project.git" }),
  );
  writeFileSync(join(installed.folder, "policy.yaml"), TEST_POLICY_FILE);
  const books = requestOf("books", { title: "Add the book model", path: "model.txt", content: "a book\n" });
  writeFileSync(join(installed.folder, "request.json"), JSON.stringify(books));
  const tea = requestOf("tea", { title: "Add the tea model", path: "tea.txt", content: "a tea\n" });
  writeFileSync(join(installed.folder, "tea.json"), JSON.stringify(tea));
  // The service of whoever runs the tests is none of this installation's: doctor gets a home of its own.
  mkdirSync(join(installed.folder, "home"));
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
    env: { ...process.env, HOME: join(installed.folder, "home") },
  });
}

/** The data folder as boros names it: the path it resolved, from the folder it was started in. */
const dataFolder = () => join(realpathSync(installed.folder), "data");

const started = () => `boros: a new installation was started at ${dataFolder()}\n`;

/** Each command that only reads or steers, with a stream where it needs one. */
const READ_OR_STEER: readonly (readonly string[])[] = [
  ["status"],
  ["report"],
  ["summary"],
  ["history", "books"],
  ["issues"],
  ["quota"],
  ["cancel", "books"],
  ["resume", "books"],
  ["authorize", "books"],
  ["stop"],
  ["put-back"],
  ["backup", "out"],
];

/** Commands asked wrongly: each is a usage error, whether or not there is an installation. */
const MISUSED: readonly (readonly string[])[] = [
  ["submit"],
  ["history"],
  ["cancel"],
  ["resume"],
  ["authorize"],
  ["backup"],
  ["no-such-command"],
];

/** Commands given a value that their schema refuses: one sentence says so, and not the usage. */
const REFUSED: readonly (readonly string[])[] = [
  ["history", "not a stream"],
  ["issues", "books"],
  ["authorize", "books", "--commit", "not-a-commit"],
  ["report", "--days=0"],
  ["summary", "--days=0"],
];

/** What a command must not say of a folder it never looked into, nor of one it never made. */
function expectNothingStarted(result: ReturnType<typeof boros>, command: string): void {
  expect(result.stderr, command).not.toContain("holds no boros database");
  expect(result.stderr, command).not.toContain("a new installation was started");
  expect(existsSync(installed.dataDir), command).toBe(false);
}

/** That a command was refused for a folder that holds no database, and said where it looked. */
function expectRefused(result: ReturnType<typeof boros>, command: string): void {
  expect(result.status, command).toBe(EXIT_FAILED);
  expect(result.stdout, command).toBe("");
  expect(result.stderr, command).toMatch(/^boros: .*\n$/);
  expect(result.stderr, command).toContain(dataFolder());
  expect(result.stderr, command).toContain("holds no boros database");
  expect(result.stderr, command).toContain("--data <folder>");
}

describe("a data folder that holds no installation", () => {
  it(
    "is refused by each command that only reads or steers, which makes nothing",
    () => {
      for (const [command = "", ...rest] of READ_OR_STEER) {
        expectRefused(boros(command, ...rest, ...withProject), command);
        expect(existsSync(installed.dataDir), command).toBe(false);
      }
      expect(existsSync(join(installed.folder, "out"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "is never looked at by a command that was asked wrongly: the usage, or the sentence on the refused value, comes first, and nothing is made",
    () => {
      for (const asked of MISUSED) {
        const result = boros(...asked, ...withProject);
        const command = asked.join(" ");
        expect(result.status, command).toBe(EXIT_USAGE);
        expect(result.stdout, command).toBe("");
        expect(result.stderr, command).toContain("usage: boros <command>");
        expectNothingStarted(result, command);
      }
      for (const asked of REFUSED) {
        const result = boros(...asked, ...withProject);
        const command = asked.join(" ");
        expect(result.status, command).toBe(EXIT_USAGE);
        expect(result.stdout, command).toBe("");
        expect(result.stderr, command).toMatch(/^boros: [^\n]+\n$/);
        expectNothingStarted(result, command);
      }
    },
    TIMEOUT_MS,
  );

  it(
    "is not started by a command that fails on what it was given before it opens the installation",
    () => {
      writeFileSync(join(installed.folder, "bad.json"), JSON.stringify({ steps: [] }));
      const project = ["--project", "project.json", "--data", "data"];
      const failing: readonly (readonly string[])[] = [
        ["submit", "bad.json", ...withProject],
        ["submit", "missing.json", ...withProject],
        ["submit", "request.json", ...project, "--policy", "missing.yaml"],
        ["serve", "--listen", "nowhere", ...withProject],
        ["serve", "--listen", "0.0.0.0:8787", ...withProject],
        ["serve", "--listen", "127.0.0.1:0", "--access", "broken.yaml", ...withProject],
        ["rehearse", "no-backup", ...withProject],
      ];
      writeFileSync(join(installed.folder, "broken.yaml"), "tokens: [");
      for (const asked of failing) {
        const result = boros(...asked);
        const command = asked.join(" ");
        expect(result.status, command).toBe(EXIT_FAILED);
        expect(result.stderr, command).toMatch(/^boros: /);
        expectNothingStarted(result, command);
      }
    },
    TIMEOUT_MS,
  );

  it(
    "is refused when the folder is there and holds no database, and is left empty",
    () => {
      mkdirSync(installed.dataDir);
      expectRefused(boros("status", ...withProject), "status");
      expectRefused(boros("history", "books", ...withProject), "history");
      expect(readdirSync(installed.dataDir)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "is told from an installation that never moved, where put-back moves nothing and says so",
    () => {
      startInstallation(installed);
      const refused = boros("put-back", ...withProject);
      expect(refused.status).toBe(EXIT_FAILED);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).toBe(
        `boros: nothing was put back: no move of boros to a new commit is recorded in ${dataFolder()}\n`,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "is started by the first submit, which says so; what comes after it says nothing more",
    () => {
      const first = boros("submit", "request.json", ...withProject);
      expect(first.status).toBe(EXIT_OK);
      expect(first.stdout).toBe("books  accepted\n");
      expect(first.stderr).toBe(started());
      expect(existsSync(join(installed.dataDir, DATABASE_FILE))).toBe(true);

      const status = boros("status", ...withProject);
      expect(status.status).toBe(EXIT_OK);
      expect(status.stderr).toBe("");
      expect(status.stdout).toMatch(/^1 under way, 0 merged in the last 24 hours\nbooks {2}/);

      const again = boros("submit", "tea.json", ...withProject);
      expect(again.status).toBe(EXIT_OK);
      expect(again.stdout).toBe("tea  accepted\n");
      expect(again.stderr).toBe("");
    },
    TIMEOUT_MS,
  );

  it(
    "is started by run, which says so",
    () => {
      const run = boros("run", ...withProject);
      expect(run.status).toBe(EXIT_OK);
      expect(run.stderr).toBe(started());
      expect(existsSync(join(installed.dataDir, DATABASE_FILE))).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "is started by serve, which says so before it listens",
    async () => {
      const child = spawn(
        process.execPath,
        [...NODE_FLAGS, BOROS, "serve", "--listen", "127.0.0.1:0", ...withProject],
        { cwd: installed.folder, stdio: ["ignore", "pipe", "pipe"] },
      );
      let errors = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        errors += chunk;
      });
      const closed = once(child, "close");
      try {
        let listening = false;
        for await (const line of createInterface({ input: child.stdout })) {
          listening = /^listening on http:\/\/\S+$/.test(line);
          if (listening) break;
        }
        expect(listening).toBe(true);
      } finally {
        child.kill("SIGTERM");
      }
      const [code] = await closed;
      expect(code).toBe(EXIT_OK);
      expect(errors.startsWith(started())).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "is said by doctor to be absent, which is not wrong",
    () => {
      const said = boros("doctor", ...withProject);
      expect(said.status).toBe(EXIT_OK);
      expect(said.stdout).toMatch(
        /^-- {5}data folder {18}The data folder is not there: submit, run or serve/m,
      );

      const asked = boros("doctor", ...withProject, "--json");
      const output = z
        .strictObject({ canWork: z.boolean(), findings: z.array(FindingSchema) })
        .parse(JSON.parse(asked.stdout));
      expect(asked.status).toBe(EXIT_OK);
      expect(output.canWork).toBe(true);
      expect(output.findings.find((finding) => finding.name === "data folder")).toMatchObject({
        status: "absent",
        where: dataFolder(),
      });
      expect(existsSync(installed.dataDir)).toBe(false);
    },
    TIMEOUT_MS,
  );
});
