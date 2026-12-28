import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileAt } from "@boros/workspace-git/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

function submit(name: string, request: ReturnType<typeof requestOf>): void {
  writeFileSync(join(installed.folder, `${name}.json`), JSON.stringify(request));
  expect(boros("submit", `${name}.json`, ...withProject).stdout).toBe(`${name}  accepted\n`);
}

describe("the resume command", () => {
  it(
    "takes a cancelled stream up again, and the next run delivers it",
    async () => {
      submit("note", requestOf("note", { title: "Add a note", path: "note.txt", content: "a note\n" }));
      expect(boros("cancel", "note", ...withProject).stdout).toBe("note  accepted\n");
      expect(boros("run", ...withProject).stdout).toMatch(
        /^note {2}parked: cancelled\. The stream was cancelled\./,
      );

      expect(boros("resume", "note", ...withProject).stdout).toBe("note  accepted\n");
      expect(boros("resume", "note", ...withProject).stdout).toBe(
        "note  rejected: unexpected_command, the stream is ready\n",
      );
      expect(boros("run", ...withProject).stdout).toMatch(/^note {2}merged at [0-9a-f]{10} {2}\(1 session, /);
      expect(await fileAt(installed.project.repository, "main", "note.txt")).toBe("a note");
    },
    TIMEOUT_MS,
  );
});
