import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CommandGates } from "@boros/gates-command";
import { nodeJob } from "@boros/jobs";
import { EffectIdSchema } from "@boros/kernel";
import { ProcessRuntime } from "@boros/runtime-process";
import { SqliteStore } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DATABASE_FILE,
  EVIDENCE_FOLDER,
  EXIT_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  RUNS_FOLDER,
} from "./constants.ts";
import { STREAM_ID_RULE } from "./given.ts";
import { leftoversOf } from "./leftovers.ts";
import {
  installTestProject,
  requestOf,
  startInstallation,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "./testing/installation.ts";
import { COMMIT, listed, STREAM, USAGE } from "./testing/stored-events.ts";

/** These tests run the command line itself, with real git and a real database. Each run takes seconds. */
const TIMEOUT_MS = 60_000;
const BOROS = join(import.meta.dirname, "..", "bin", "boros.mjs");
const NODE_FLAGS = ["--disable-warning=ExperimentalWarning"];
const ESCAPE = "\u001b";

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

describe("the history of a stream, asked of the command line", () => {
  it(
    "shows a merged stream from its request to the trunk, and nothing that commands the terminal",
    () => {
      const request = { ...books, intent: `Sell books${ESCAPE}[31m in the shop.\u0007` };
      writeFileSync(join(installed.folder, "books.json"), JSON.stringify(request));
      expect(boros("submit", "books.json", ...withProject).status).toBe(EXIT_OK);
      expect(boros("run", ...withProject).status).toBe(EXIT_OK);

      const history = boros("history", "books", ...withProject);
      expect(history.status).toBe(EXIT_OK);
      expect(history.stderr).toBe("");
      const lines = history.stdout.trimEnd().split("\n");
      expect(lines.at(0)).toMatch(
        /^\d{4}-\d{2}-\d{2}T\S+Z {2}stream planned in 1 step by owner: Sell books in the shop\.$/,
      );
      expect(lines.at(-1)).toMatch(/^\d{4}-\d{2}-\d{2}T\S+Z {2}stream merged at [0-9a-f]+$/);
      expect(lines.some((line) => /run succeeded, step 1, attempt 1: .*\(consumed /.test(line))).toBe(true);
      for (const line of lines) expect(line).not.toMatch(/\p{Cc}/u);
    },
    TIMEOUT_MS,
  );

  it(
    "says that a stream does not exist, and fails",
    () => {
      startInstallation(installed);
      const history = boros("history", "nope", ...withProject);
      expect(history.status).toBe(EXIT_FAILED);
      expect(history.stdout).toBe("");
      expect(history.stderr).toBe("boros: no stream nope in project shop\n");
    },
    TIMEOUT_MS,
  );

  it(
    "answers how it is used when the stream is missing, and in one sentence when it is not the name of one",
    () => {
      const missing = boros("history", ...withProject);
      expect(missing.status).toBe(EXIT_USAGE);
      expect(missing.stdout).toBe("");
      expect(missing.stderr).toContain("history <stream>");

      const wrong = boros("history", "not a stream", ...withProject);
      expect(wrong.status).toBe(EXIT_USAGE);
      expect(wrong.stdout).toBe("");
      expect(wrong.stderr).toBe(`boros: "not a stream" is not a stream id: ${STREAM_ID_RULE}\n`);
    },
    TIMEOUT_MS,
  );

  it(
    "of a stream whose evidence was removed shows every event, and says it where a line points at a folder that the removal took",
    async () => {
      startInstallation(installed);
      // The data folder is named whole, as the folders that the log names were.
      const data = ["--project", "project.json", "--data", installed.dataDir, "--policy", "policy.yaml"];
      const runtime = new ProcessRuntime(join(installed.dataDir, RUNS_FOLDER), (dir) =>
        nodeJob("unused.ts", [dir]),
      );
      const gates = new CommandGates(join(installed.dataDir, EVIDENCE_FOLDER));
      const run = runtime.folderOf({ stream: STREAM, id: EffectIdSchema.parse("run-1") });
      const gate = join(gates.folderOf({ stream: STREAM, id: EffectIdSchema.parse("round-1") }), "1-check");
      // A run that the stream makes once it is taken up again, after the removal.
      const later = runtime.folderOf({ stream: STREAM, id: EffectIdSchema.parse("run-2") });
      for (const dir of [run, gate]) mkdirSync(dir, { recursive: true });
      const store = new SqliteStore(join(installed.dataDir, DATABASE_FILE));
      const log = listed([
        { type: "StreamPlanned", intent: "Sell books", plan: [{ title: "a", instructions: "do a" }] },
        { type: "RunFailed", step: 0, attempt: 1, usage: USAGE, why: `No report. Its folder is ${run}.` },
        { type: "GatesFailed", purpose: "step", gate: "check", detail: `Its folder is ${gate}.` },
        { type: "StreamMerged", commit: COMMIT },
        { type: "RunFailed", step: 0, attempt: 2, usage: USAGE, why: `No report. Its folder is ${later}.` },
      ]);
      await store.transaction((tx) => tx.append(log));
      store.close();
      const before = boros("history", STREAM, ...data)
        .stdout.trimEnd()
        .split("\n");

      // The record holds the days of the policy of the removal, which are not the thirty of this one.
      await leftoversOf(installed.dataDir, runtime, gates).remove(STREAM, 45);
      expect([existsSync(run), existsSync(gate)]).toEqual([false, false]);
      mkdirSync(later, { recursive: true });

      const history = boros("history", STREAM, ...data);
      expect(history.status).toBe(EXIT_OK);
      expect(history.stderr).toBe("");
      const removed = "  (the evidence was removed after 45 days)";
      expect(before).toHaveLength(6);
      expect(history.stdout.trimEnd().split("\n")).toEqual([
        before[0],
        `${before[1]}${removed}`,
        before[2],
        `  Its folder is ${gate}.${removed}`,
        before[4],
        before[5],
      ]);
      expect(before[5]).toContain(later);
      expect(existsSync(later)).toBe(true);
    },
    TIMEOUT_MS,
  );
});
