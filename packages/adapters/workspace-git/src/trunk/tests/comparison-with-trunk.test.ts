import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import {
  commitAt,
  commitLikeARun,
  createRepository,
  pushedElsewhere,
  watchingGit,
} from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-comparison-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the model" };
const TRUNK = "refs/heads/main";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let start: CommitId;
let path: string;
let unwatch = () => {};
afterEach(() => unwatch());

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const files = { "README.md": "A shop.\n", "prices.txt": "10\n20\n30\n", ".gitignore": "node_modules\n" };
  const repository = await createRepository(folder, files);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  start = CommitIdSchema.parse(await commitAt(repository, TRUNK));
  path = (await workspaces.prepare(project, stream)).path;
});

async function compareAfter(...known: CommitId[]) {
  const compared = await workspaces.compareWithTrunk(project, stream, known);
  if (compared.kind !== "compared") throw new Error("There was nothing to compare from.");
  return compared;
}

async function copyOfProject(): Promise<string> {
  const copy = join(folder, "copy");
  mkdirSync(copy);
  await gitOutputWithFilesAllowed(copy, ["clone", "--quiet", project.repository, "."]);
  return copy;
}

async function pushToTrunk(copy: string): Promise<CommitId> {
  await gitOutputWithFilesAllowed(copy, ["push", "--quiet", "origin", `HEAD:${TRUNK}`]);
  return CommitIdSchema.parse(await commitAt(copy, "HEAD"));
}

async function commitWithFilesOfStart(day: string, message: string, ...parents: string[]): Promise<CommitId> {
  const under = parents.flatMap((parent) => ["-p", parent]);
  const made = ["commit-tree", `${start}^{tree}`, ...under, "-m", message];
  const dated = { GIT_COMMITTER_DATE: `${day}T12:00:00Z` };
  return CommitIdSchema.parse(await gitOutput(project.repository, made, undefined, dated));
}

describe("the entries of the trunk that a stream is compared with", () => {
  it("says of a merge only what the merge itself changed", async () => {
    const copy = await copyOfProject();
    await gitOutput(copy, ["checkout", "--quiet", "-b", "side"]);
    writeFileSync(join(copy, "prices.txt"), "11\n20\n30\n");
    writeFileSync(join(copy, "side.txt"), "from the side\n");
    await commitLikeARun(copy, "Work beside");
    const beside = await commitAt(copy, "HEAD");
    await gitOutput(copy, ["checkout", "--quiet", "main"]);
    writeFileSync(join(copy, "prices.txt"), "12\n20\n30\n");
    writeFileSync(join(copy, "known.txt"), "seen before\n");
    await commitLikeARun(copy, "Work that is known");
    const known = await pushToTrunk(copy);
    await gitOutput(copy, ["checkout", "--quiet", "side"]);
    await gitOutput(copy, ["merge", "--quiet", "--no-commit", "--strategy=ours", "main"]);
    writeFileSync(join(copy, "known.txt"), "seen before\n");
    writeFileSync(join(copy, "prices.txt"), "13\n20\n30\n");
    await commitLikeARun(copy, "Take the trunk in");
    const merge = await pushToTrunk(copy);

    expect((await compareAfter(known)).entries).toEqual([
      { commit: beside, title: "Work beside", paths: ["prices.txt", "side.txt"] },
      { commit: merge, title: "Take the trunk in", paths: ["prices.txt"] },
    ]);
  });

  it("names every path as it is, both ends of a move, and a commit that changed none or says nothing", async () => {
    const copy = await copyOfProject();
    mkdirSync(join(copy, "docs"));
    renameSync(join(copy, "prices.txt"), join(copy, "docs", "prices.txt"));
    writeFileSync(join(copy, " first.txt"), "a name that starts with a space\n");
    writeFileSync(join(copy, "olá\n.txt"), "a name of two lines\n");
    await commitLikeARun(copy, "Move the  prices\nof the shop\n\nThe body is no title.");
    const moved = await commitAt(copy, "HEAD");
    const quiet = ["commit", "--quiet", "--allow-empty", "--allow-empty-message", "--message", ""];
    await gitOutput(copy, quiet);
    const last = await pushToTrunk(copy);

    expect((await compareAfter()).entries).toEqual([
      {
        commit: moved,
        title: "Move the  prices of the shop",
        paths: [" first.txt", "docs/prices.txt", "olá\n.txt", "prices.txt"],
      },
      { commit: last, title: "", paths: [] },
    ]);
  });

  it("come each after the one it grew from, whatever the clocks of those who made them said", async () => {
    const early = await commitWithFilesOfStart("2026-03-03", "The first", start);
    const late = await commitWithFilesOfStart("2026-02-02", "The second", early);
    const merge = await commitWithFilesOfStart("2026-04-04", "Both", early, late);
    await gitOutput(project.repository, ["update-ref", TRUNK, merge]);

    const titles = (await compareAfter()).entries.map(({ title }) => title);
    expect(titles).toEqual(["The first", "The second", "Both"]);
  });

  it("names a link to another repository that an entry moved", async () => {
    const copy = await copyOfProject();
    await gitOutput(copy, ["update-index", "--add", "--cacheinfo", `160000,${start},library`]);
    await gitOutput(copy, ["commit", "--quiet", "--message", "Add the library"]);
    const commit = await pushToTrunk(copy);

    expect((await compareAfter()).entries).toEqual([
      { commit, title: "Add the library", paths: ["library"] },
    ]);
  });
});

describe("where a stream left a trunk that was written anew", () => {
  it("is nowhere when the two share no commit, and the stream is then compared from a commit that is known", async () => {
    writeFileSync(join(path, "model.txt"), "a book\n");
    await workspaces.seal(project, stream, label);
    const anew = await commitWithFilesOfStart("2026-01-01", "Start again");
    await gitOutput(project.repository, ["update-ref", TRUNK, anew]);

    expect(await workspaces.compareWithTrunk(project, stream, [start])).toEqual({
      kind: "nothing-to-compare-from",
    });
    expect(await compareAfter(anew)).toEqual({
      kind: "compared",
      from: anew,
      to: anew,
      entries: [],
      pathsOfStream: [".gitignore", "README.md", "model.txt", "prices.txt"],
    });
  });

  it.each(["merge-base --all ", "cat-file -e ", "merge-base --is-ancestor "])(
    "is a failure, and not nowhere, when git could not tell: %s",
    async (asked) => {
      const known = CommitIdSchema.parse(
        await pushedElsewhere(folder, project.repository, "new.txt", "new\n"),
      );
      unwatch = watchingGit(join(folder, "watching"), {
        before: `case "$*" in *${asked.replaceAll(" ", "\\ ")}*) echo "fatal: no memory" >&2; exit 128 ;; esac`,
      });

      await expect(workspaces.compareWithTrunk(project, stream, [known])).rejects.toThrow(
        /^git (merge-base|cat-file) .+ could not tell in .+project\.git\. Git said: fatal: no memory$/,
      );
    },
  );

  it("is a failure too when git could not tell which known commit is the latest", async () => {
    unwatch = watchingGit(join(folder, "watching"), {
      before: 'case "$*" in *"rev-list "*) echo "fatal: no memory" >&2; exit 128 ;; esac',
    });

    await expect(workspaces.compareWithTrunk(project, stream, [])).rejects.toThrow("fatal: no memory");
  });
});

describe("the paths that a stream changed, as its folder holds them", () => {
  it("are named as they are, staged or not, without what the project ignores", async () => {
    renameSync(join(path, "prices.txt"), join(path, "costs.txt"));
    await gitOutput(path, ["add", "--all"]);
    writeFileSync(join(path, " README.md"), "a name that starts with a space\n");
    mkdirSync(join(path, "node_modules"));
    writeFileSync(join(path, "node_modules", "package.js"), "installed\n");
    expect((await compareAfter()).pathsOfStream).toEqual([" README.md", "costs.txt", "prices.txt"]);

    await gitOutput(path, ["add", "--all"]);
    expect((await compareAfter()).pathsOfStream).toEqual([" README.md", "costs.txt", "prices.txt"]);
  });

  it("are those of a commit too that a run made off the branch of the stream", async () => {
    await gitOutput(path, ["checkout", "--quiet", "--detach"]);
    writeFileSync(join(path, "model.txt"), "a book\n");
    await commitLikeARun(path, "Work off the branch");

    expect(await workspaces.streamHead(project, stream)).toBe(start);
    expect((await compareAfter()).pathsOfStream).toEqual(["model.txt"]);
  });

  it("are those of the branch too when the folder was left on the trunk, off the branch", async () => {
    writeFileSync(join(path, "model.txt"), "a book\n");
    await workspaces.seal(project, stream, label);
    await gitOutput(path, ["checkout", "--quiet", "--detach", TRUNK]);

    expect(existsSync(join(path, "model.txt"))).toBe(false);
    expect((await compareAfter()).pathsOfStream).toEqual(["model.txt"]);
  });

  it("leaves what git knows of the folder as it was", async () => {
    const index = join(project.repository, "worktrees", stream, "index");
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(path, "README.md"), later, later);
    const before = readFileSync(index);

    expect((await compareAfter()).pathsOfStream).toEqual([]);
    expect(readFileSync(index).equals(before)).toBe(true);
    await gitOutput(path, ["status"]);
    expect(readFileSync(index).equals(before)).toBe(false);
  });

  it("reads the shelf alone while part of the folder is still there", async () => {
    writeFileSync(join(path, "model.txt"), "a book\n");
    const data = join(project.repository, "worktrees", stream);
    const kept = join(folder, "kept");
    const keep = `[ -e '${kept}' ] || cp -R '${data}' '${kept}'`;
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *"update-ref refs/boros/shelved/"*) ${keep} ;; esac`,
    });
    await workspaces.shelve(project, stream);
    unwatch();
    renameSync(kept, data);
    mkdirSync(path);
    writeFileSync(join(path, "README.md"), "half removed\n");

    expect((await compareAfter()).pathsOfStream).toEqual(["model.txt"]);
    expect(existsSync(data)).toBe(true);
  });

  it("are read once what an earlier boros left in the workspace is out of the way", async () => {
    const lock = join(project.repository, "worktrees", stream, "index.lock");
    writeFileSync(lock, "");
    const next = new GitWorkspaces(join(folder, "workspaces"));

    await next.compareWithTrunk(project, stream, []);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("a trunk that is kept at a remote", () => {
  it("fails the comparison when the remote cannot be read", async () => {
    const lost = ProjectConfigSchema.parse({ ...project, remote: { url: join(folder, "nowhere.git") } });
    const impatient = new GitWorkspaces(join(folder, "workspaces"), undefined, {
      pausesMs: [],
      pause: async () => {},
    });
    await pushedElsewhere(folder, project.repository, "README.md", "Another shop.\n");

    await expect(impatient.compareWithTrunk(lost, stream, [start])).rejects.toThrow(
      "The branch main of the remote could not be read.",
    );
  });
});
