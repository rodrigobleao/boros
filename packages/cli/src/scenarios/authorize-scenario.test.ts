import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_COMMIT_PREFIX_CHARS } from "@boros/kernel";
import { commitAt, fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMIT_RULE, STREAM_ID_RULE } from "../commands/given.ts";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, SHORT_COMMIT_CHARS } from "../constants.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";

/** These tests run the real command, real git and real processes. Each one may take several seconds. */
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
});
afterEach(() => installed.remove());

const withProject = ["--project", "project.json", "--data", "data", "--policy", "policy.yaml"];

function boros(...args: string[]) {
  return spawnSync(process.execPath, [...NODE_FLAGS, BOROS, ...args], {
    cwd: installed.folder,
    encoding: "utf8",
  });
}

/** Parks a stream whose change is above what its request lets in, and answers the commit it keeps and the trunk. */
async function parked(): Promise<{ readonly kept: string; readonly trunk: string }> {
  const { repository } = installed.project;
  const trunk = await commitAt(repository, "main");
  const request = requestOf("secret", {
    title: "Add the settings of production",
    path: ".env.production",
    content: "TOKEN=abc\n",
  });
  writeFileSync(join(installed.folder, "secret.json"), JSON.stringify(request));
  expect(boros("submit", "secret.json", ...withProject).stdout).toBe("secret  accepted\n");
  expect(boros("run", ...withProject).stdout).toMatch(/^secret {2}parked: needs_authorization\./);
  return { kept: await commitAt(repository, "boros/secret"), trunk };
}

/** Checks that the stream is still parked on its change, and that nothing of it reached the trunk. */
async function stillParked(trunk: string): Promise<void> {
  expect(boros("run", ...withProject).stdout).toMatch(/^secret {2}parked: needs_authorization\./);
  expect(await commitAt(installed.project.repository, "main")).toBe(trunk);
}

async function mergedExactly(kept: string): Promise<void> {
  const { repository } = installed.project;
  expect(boros("run", ...withProject).stdout).toMatch(/^secret {2}merged at /);
  expect(await commitAt(repository, "main")).toBe(kept);
  expect(await fileAt(repository, "main", ".env.production")).toBe("TOKEN=abc");
}

function rejectedFor(kept: string): string {
  return `secret  rejected: another_commit, the stream is parked\nthe stream keeps commit ${kept.slice(0, SHORT_COMMIT_CHARS)}\n`;
}

describe("the authorize command", () => {
  it(
    "lets into the trunk the change that the stream kept, and no other commit than the one that is named",
    async () => {
      const { kept, trunk } = await parked();

      const wrong = boros("authorize", "secret", "--commit", "e".repeat(40), ...withProject);
      expect(wrong.status).toBe(EXIT_FAILED);
      expect(wrong.stdout).toBe(rejectedFor(kept));
      expect(boros("resume", "secret", ...withProject).stdout).toBe(
        "secret  rejected: needs_authorization, the stream is parked\n",
      );
      await stillParked(trunk);

      const right = boros("authorize", "secret", "--commit", kept, ...withProject);
      expect(right.stdout).toBe("secret  accepted\n");
      expect(right.status).toBe(EXIT_OK);
      await mergedExactly(kept);
    },
    TIMEOUT_MS,
  );

  it(
    "takes the beginning of the kept commit that history and status show",
    async () => {
      const { kept } = await parked();
      const shown = kept.slice(0, SHORT_COMMIT_CHARS);
      expect(boros("history", "secret", ...withProject).stdout).toContain(shown);

      const right = boros("authorize", "secret", "--commit", shown, ...withProject);
      expect(right.stderr).toBe("");
      expect(right.stdout).toBe("secret  accepted\n");
      expect(right.status).toBe(EXIT_OK);
      await mergedExactly(kept);
    },
    TIMEOUT_MS,
  );

  it(
    "refuses the beginning of another commit, and says which commit the stream keeps",
    async () => {
      const { kept, trunk } = await parked();

      const wrong = boros(
        "authorize",
        "secret",
        "--commit",
        trunk.slice(0, SHORT_COMMIT_CHARS),
        ...withProject,
      );
      expect(wrong.status).toBe(EXIT_FAILED);
      expect(wrong.stdout).toBe(rejectedFor(kept));
      expect(wrong.stderr).toBe("");
      await stillParked(trunk);
    },
    TIMEOUT_MS,
  );

  it(
    "answers in one sentence, and sends nothing to the stream, a commit too short or not written in hex",
    async () => {
      const { kept, trunk } = await parked();

      for (const written of [
        kept.slice(0, MIN_COMMIT_PREFIX_CHARS - 1),
        "g".repeat(SHORT_COMMIT_CHARS),
        "",
      ]) {
        const wrong = boros("authorize", "secret", `--commit=${written}`, ...withProject);
        expect(wrong.status, written).toBe(EXIT_USAGE);
        expect(wrong.stdout, written).toBe("");
        expect(wrong.stderr, written).toBe(`boros: ${COMMIT_RULE}\n`);
      }
      await stillParked(trunk);
      // Nothing was told to the stream: it was never let in.
      const history = boros("history", "secret", ...withProject);
      expect(history.status).toBe(EXIT_OK);
      expect(history.stdout).toContain("  stream parked, needs_authorization: ");
      expect(history.stdout).not.toContain("stream authorized");
    },
    TIMEOUT_MS,
  );
});

describe("the history of a stream that was cancelled, taken up again and let in", () => {
  it(
    "names on the line of each order the one who asked for the stream, who gave them all",
    async () => {
      const request = requestOf("secret", {
        title: "Add the settings of production",
        path: ".env.production",
        content: "TOKEN=abc\n",
      });
      writeFileSync(join(installed.folder, "secret.json"), JSON.stringify(request));
      expect(boros("submit", "secret.json", ...withProject).stdout).toBe("secret  accepted\n");
      expect(boros("cancel", "secret", "--why", "Not now.", ...withProject).stdout).toBe(
        "secret  accepted\n",
      );
      expect(boros("resume", "secret", ...withProject).stdout).toBe("secret  accepted\n");
      expect(boros("run", ...withProject).stdout).toMatch(/^secret {2}parked: needs_authorization\./);
      const kept = await commitAt(installed.project.repository, "boros/secret");
      expect(boros("authorize", "secret", ...withProject).stdout).toBe("secret  accepted\n");
      await mergedExactly(kept);

      const said = boros("history", "secret", ...withProject)
        .stdout.split("\n")
        .map((line) => line.replace(/^\S+ {2}/, ""));
      const asker = /^stream (?:opened|planned in \d+ steps?) by ([^,:]+)/.exec(said[0] ?? "")?.[1];
      expect(asker).toBeDefined();
      expect(asker).not.toBe("boros itself");
      expect(said).toContain(`stream parked, cancelled by ${asker}: Not now.`);
      expect(said).toContain(`stream resumed by ${asker}`);
      expect(said).toContain(`stream authorized by ${asker} at ${kept.slice(0, SHORT_COMMIT_CHARS)}`);
    },
    TIMEOUT_MS,
  );
});

describe("an order to a stream that is not the name of one", () => {
  it(
    "is answered in one sentence that says what a stream id is made of, with no usage",
    () => {
      for (const order of [["cancel"], ["resume"], ["authorize"], ["authorize", "--commit", "abcdef1"]]) {
        const [command = "", ...rest] = order;
        const wrong = boros(command, "not a stream", ...rest, ...withProject);
        expect(wrong.status, command).toBe(EXIT_USAGE);
        expect(wrong.stdout, command).toBe("");
        expect(wrong.stderr, command).toBe(`boros: "not a stream" is not a stream id: ${STREAM_ID_RULE}\n`);
      }
      // A stream that is left out is a command used wrong, and is answered with how boros is used.
      expect(boros("authorize", ...withProject).stderr).toContain("authorize <stream> [--commit <id>]");
    },
    TIMEOUT_MS,
  );
});
