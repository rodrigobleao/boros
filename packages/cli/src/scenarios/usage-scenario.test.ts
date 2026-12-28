import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, USAGE } from "../constants.ts";
import {
  installTestProject,
  requestOf,
  TEST_POLICY_FILE,
  type TestInstallation,
} from "../testing/installation.ts";

/** These tests run the command line itself, with real git and a real database. Each run takes seconds. */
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

describe("a command that does not exist, or that lacks what it needs", () => {
  it(
    "is answered with how boros is used, and nothing else",
    () => {
      const asked = [
        [...withProject],
        ["nope", ...withProject],
        ["submit", ...withProject],
        ["backup", ...withProject],
        ["rehearse", ...withProject],
        ["restore", "--data", "elsewhere"],
        ["restore", "copy", "--data", "elsewhere"],
        ["restore", "--project", "project.json", "--data", "elsewhere"],
        ["token", "--data", "data"],
        ["status"],
      ];
      for (const args of asked) {
        const misused = boros(...args);
        expect(misused.status, args.join(" ")).toBe(EXIT_USAGE);
        expect(misused.stdout, args.join(" ")).toBe("");
        expect(misused.stderr, args.join(" ")).toBe(USAGE);
      }
    },
    TIMEOUT_MS,
  );
});

describe("serve, given two projects that both say selfUpdate", () => {
  it(
    "fails and names both, before it reads the policy, opens the installation or listens",
    () => {
      for (const id of ["shop", "blog"])
        writeFileSync(
          join(installed.folder, `${id}.json`),
          JSON.stringify({ ...installed.project, id, selfUpdate: true }),
        );
      const projects = ["--project", "shop.json", "--project", "blog.json"];
      const refused = boros("serve", ...projects, "--data", "data", "--policy", "missing.yaml");
      expect(refused.stderr).toBe(
        "boros: this boros can follow the trunk of one project, and more than one says selfUpdate: shop, blog\n",
      );
      expect(refused.stdout).toBe("");
      expect(refused.status).toBe(EXIT_FAILED);
      expect(existsSync(installed.dataDir)).toBe(false);
    },
    TIMEOUT_MS,
  );
});

describe("a backup, from the command line", () => {
  it(
    "is made, rehearsed and restored when it is given the folder it needs",
    () => {
      const request = requestOf("note", { title: "Add a note", path: "note.txt", content: "a note\n" });
      writeFileSync(join(installed.folder, "note.json"), JSON.stringify(request));
      expect(boros("submit", "note.json", ...withProject).stdout).toBe("note  accepted\n");

      const made = boros("backup", "copy", ...withProject);
      expect(made.stderr).toBe("");
      expect(made.stdout).toMatch(/^backed up 1 streams and \d+ events to /);
      expect(made.status).toBe(EXIT_OK);

      const rehearsed = boros("rehearse", "copy", ...withProject);
      expect(rehearsed.stdout).toMatch(/^the backup is good: 1 streams, /);
      expect(rehearsed.status).toBe(EXIT_OK);

      writeFileSync(
        join(installed.folder, "restored.json"),
        JSON.stringify({ ...installed.project, repository: "restored.git" }),
      );
      const restored = boros("restore", "copy", "--project", "restored.json", "--data", "restored");
      expect(restored.stderr).toBe("");
      expect(restored.stdout).toMatch(/^the backup is good: 1 streams, /);
      expect(restored.status).toBe(EXIT_OK);
      expect(boros("status", "--project", "restored.json", "--data", "restored").stdout).toMatch(
        /\nnote {2}/,
      );
    },
    TIMEOUT_MS,
  );
});
