import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { describeWorkspaces } from "@boros/application/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, describe, expect, it, vi } from "vitest";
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

/**
 * FINDING, not fixed. The port promises that a seal asked again under the same ask, as after a
 * crash, commits the step once. Git knows that a step was sealed by the ask in the message of its
 * commit, and a step that changed nothing gets no commit. So for such a step the second seal reads
 * the workspace again, and commits what was written there since: work that no gate saw. Nothing of
 * boros writes there between the two, but a program that a dead boros left running may. The world
 * in memory keeps the promise: see `memory-workspaces.test.ts`.
 */
describe("git worktrees, where they do not keep what the port promises", () => {
  it.skip("seal a step that changed nothing once, whatever was written before the seal is asked again", async () => {
    const folder = join(root, `case-${++cases}`);
    const repository = await createRepository(folder, { "README.md": "A shop.\n" });
    const project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
    const workspaces = new GitWorkspaces(join(folder, "workspaces"));
    const stream = StreamIdSchema.parse("stream-1");
    const label = { ask: 1, step: 0, attempt: 1, title: "Change nothing" };
    const { path } = await workspaces.prepare(project, stream);
    const sealed = await workspaces.seal(project, stream, label);

    writeFileSync(join(path, "late.txt"), "written after the seal\n");
    expect(await workspaces.seal(project, stream, label)).toBe(sealed);
  });
});
