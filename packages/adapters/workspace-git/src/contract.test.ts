import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { describeWorkspaces } from "@boros/application/testing";
import { afterAll, vi } from "vitest";
import { git } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-contract-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let cases = 0;

describeWorkspaces("git worktrees of a project that is kept at a remote", async (files) => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, files);
  const remote = await createRemote(folder, repository);
  return {
    workspaces: new GitWorkspaces(join(folder, "workspaces")),
    project: ProjectConfigSchema.parse({
      id: "shop",
      organization: "acme",
      repository,
      remote: { url: remote },
    }),
    write: (into, path, content) => {
      mkdirSync(dirname(join(into, path)), { recursive: true });
      writeFileSync(join(into, path), content);
    },
    read: (from, path) => {
      try {
        return readFileSync(join(from, path), "utf8");
      } catch {
        return undefined;
      }
    },
    moveTrunk: async (path, content) => {
      await pushedElsewhere(folder, remote, path, content);
    },
    trunk: () => commitAt(remote, "main"),
    offered: async (stream) => {
      const held = await git(remote, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/boros/checks/${stream}`,
      ]);
      return held.ok ? held.output : undefined;
    },
  };
});
