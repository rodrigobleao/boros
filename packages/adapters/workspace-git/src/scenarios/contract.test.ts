import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { describeWorkspaces } from "@boros/application/testing";
import { afterAll } from "vitest";
import { GitWorkspaces } from "../git-workspaces.ts";
import { git, gitOutput } from "../shared/git.ts";
import { commitAt, createRemote, createRepository, messageAt, pushedElsewhere } from "../testing/index.ts";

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
    remove: (from, path) => rmSync(join(from, path)),
    makeProgram: (into, path) => chmodSync(join(into, path), 0o755),
    writeLink: (into, path, target) => {
      rmSync(join(into, path), { force: true });
      symlinkSync(target, join(into, path));
    },
    read: (from, path) => {
      try {
        return readFileSync(join(from, path), "utf8");
      } catch {
        return undefined;
      }
    },
    readPatch: (patch) => readFileSync(patch, "utf8"),
    moveTrunk: async (path, content) => {
      await pushedElsewhere(folder, remote, path, content);
    },
    moveTrunkBackTo: async (commit) => {
      await gitOutput(remote, ["update-ref", "refs/heads/main", commit]);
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
    isReviewedKept: async (commit) => {
      const name = `refs/boros/reviewed/${commit}`;
      return (await git(repository, ["rev-parse", "--verify", "--quiet", name])).output === commit;
    },
    messageOfLastSeal: (stream) => messageAt(repository, `boros/${stream}`),
  };
});
