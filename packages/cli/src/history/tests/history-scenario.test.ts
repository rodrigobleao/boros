import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOutput } from "@boros/workspace-git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STREAM_ID_RULE } from "../../commands/given.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE } from "../../constants.ts";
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
        /^\d{4}-\d{2}-\d{2}T\S+Z {2}stream planned in 1 step by owner, forecast \$50\.00 for the whole stream from the budget of the policy: Sell books in the shop\.$/,
      );
      expect(lines.at(-1)).toMatch(/^\d{4}-\d{2}-\d{2}T\S+Z {2}stream merged at [0-9a-f]+$/);
      expect(
        lines.some((line) => /run succeeded, step 1, attempt 1, base [0-9a-f]{10}: .*\(consumed /.test(line)),
      ).toBe(true);
      for (const line of lines) expect(line).not.toMatch(/\p{Cc}/u);
    },
    TIMEOUT_MS,
  );

  it(
    "answers from the log alone the base of a run, what passed and on which commit, and the model that answered",
    async () => {
      const { project } = installed;
      const inRepository = (...args: string[]) => gitOutput(project.repository, args);
      const trunkBefore = await inRepository("rev-parse", "--short=10", "main");
      writeFileSync(join(installed.folder, "books.json"), JSON.stringify(books));
      expect(boros("submit", "books.json", ...withProject).status).toBe(EXIT_OK);
      expect(boros("run", ...withProject).status).toBe(EXIT_OK);

      const gatesOfNow = [{ name: "another", command: ["node", "check.mjs"] }];
      writeFileSync(
        join(installed.folder, "project.json"),
        JSON.stringify({ ...project, repository: "project.git", gates: gatesOfNow }),
      );
      const history = boros("history", "books", ...withProject);
      expect(history.status).toBe(EXIT_OK);
      const said = history.stdout.split("\n").map((line) => line.replace(/^\S+ {2}/, ""));

      const run = said.find((line) => line.startsWith("run succeeded"));
      expect(run).toMatch(
        /^run succeeded, step 1, attempt 1, base [0-9a-f]{10}: .* {2}\(consumed .*, answered by scripted\)$/,
      );
      expect(run).toContain(`, base ${trunkBefore}: `);

      const passed = said.find((line) => line.startsWith("gates passed"));
      const [, judged, names] = /^gates passed \(step\) at ([0-9a-f]{10}): (.+)$/.exec(passed ?? "") ?? [];
      expect(names).toBe(project.gates.map(({ name }) => name).join(", "));
      const sealed = said
        .find((line) => line.startsWith("step 1 sealed at "))
        ?.split(" ")
        .at(-1);
      const filesOf = (commit: string | undefined) =>
        inRepository("rev-parse", "--verify", `${commit}^{tree}`);
      expect(await filesOf(judged)).toBe(await filesOf(sealed));
      expect(await filesOf(judged)).not.toBe(await filesOf(trunkBefore));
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
});
