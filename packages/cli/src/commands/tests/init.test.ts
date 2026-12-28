import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { gitOutput } from "@boros/workspace-git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initialize } from "../init.ts";

const TIMEOUT_MS = 60_000;

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-init-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function projectAt(repository: string, remote: boolean) {
  return ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository,
    trunk: "develop",
    ...(remote ? { remote: { url: "https://example.com/acme/shop.git" } } : {}),
  });
}

describe("init", () => {
  it(
    "makes an empty bare repository that opens on the trunk, and makes the folders above it",
    async () => {
      const path = join(folder, "deep", "er", "shop.git");
      expect(await initialize(projectAt(path, true))).toEqual({ kind: "made", path });
      expect(await gitOutput(path, ["rev-parse", "--is-bare-repository"])).toBe("true");
      expect(await gitOutput(path, ["symbolic-ref", "HEAD"])).toBe("refs/heads/develop");
      expect(await gitOutput(path, ["for-each-ref"])).toBe("");
    },
    TIMEOUT_MS,
  );

  it(
    "uses a folder that exists and is empty",
    async () => {
      const path = join(folder, "empty");
      mkdirSync(path);
      expect(await initialize(projectAt(path, true))).toEqual({ kind: "made", path });
      expect(await gitOutput(path, ["rev-parse", "--is-bare-repository"])).toBe("true");
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a project that names no remote, and makes nothing",
    async () => {
      const path = join(folder, "shop.git");
      expect(await initialize(projectAt(path, false))).toEqual({ kind: "no-remote" });
      expect(readdirSync(folder)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a folder that holds a file, and leaves the file as it is",
    async () => {
      const path = join(folder, "busy");
      mkdirSync(path);
      writeFileSync(join(path, "notes.txt"), "mine\n");
      expect(await initialize(projectAt(path, true))).toEqual({ kind: "not-empty", path });
      expect(readdirSync(path)).toEqual(["notes.txt"]);
      expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("mine\n");
    },
    TIMEOUT_MS,
  );

  it(
    "run a second time refuses, and leaves the repository as it was",
    async () => {
      const path = join(folder, "shop.git");
      const project = projectAt(path, true);
      await initialize(project);
      await gitOutput(path, ["symbolic-ref", "HEAD", "refs/heads/other"]);
      const before = readdirSync(path, { recursive: true }).sort();

      expect(await initialize(project)).toEqual({ kind: "not-empty", path });
      expect(await gitOutput(path, ["symbolic-ref", "HEAD"])).toBe("refs/heads/other");
      expect(readdirSync(path, { recursive: true }).sort()).toEqual(before);
    },
    TIMEOUT_MS,
  );

  it(
    "leaves nothing behind when git refuses the trunk, so that the next run is not stuck",
    async () => {
      const fresh = join(folder, "fresh.git");
      const empty = join(folder, "empty");
      mkdirSync(empty);
      const bad = (path: string) => ({ ...projectAt(path, true), trunk: "bad..name" });

      await expect(initialize(bad(fresh))).rejects.toThrow("failed");
      await expect(initialize(bad(empty))).rejects.toThrow("failed");
      expect(existsSync(fresh)).toBe(false);
      expect(readdirSync(empty)).toEqual([]);
      expect(await initialize(projectAt(empty, true))).toEqual({ kind: "made", path: empty });
    },
    TIMEOUT_MS,
  );
});
