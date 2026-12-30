import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import { commitAt, commitLikeARun, createRepository, watchingGit } from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-shelf-refusals-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the model" };
const SHELF = "refs/boros/shelved/boros/stream-1";
const BRANCH = "refs/heads/boros/stream-1";

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
/** The folder of the workspace of the first stream, and the data that git keeps of it. */
let path: string;
let data: string;
/** Takes away the program that a test put before git. */
let unwatch = () => {};
afterEach(() => unwatch());

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "old.txt": "to go\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  path = join(folder, "workspaces", first);
  data = join(repository, "worktrees", first);
});

/** The first stream in the middle of its second step: a step is sealed, and a file is changed in no commit. Answers the commit. */
async function midway(): Promise<string> {
  await workspaces.prepare(project, first);
  writeFileSync(join(path, "model.txt"), "a book\n");
  const sealed = await workspaces.seal(project, first, label);
  writeFileSync(join(path, "README.md"), "A shop, half described.\n");
  return sealed;
}

/** What is left of the workspace of the first stream: what its folder holds in no commit, when it is there, and its shelf. */
async function leftOf() {
  const loose = existsSync(path) ? await gitOutput(path, ["status", "--porcelain"]) : undefined;
  const shelf = (await git(project.repository, ["rev-parse", "--verify", "--quiet", SHELF])).ok;
  return { loose, shelf };
}

const IN_ITS_FOLDER = { loose: "M README.md", shelf: false };
const SHELVED = { loose: undefined, shelf: true };

/** A message that says a workspace was not shelved, and then why, as a pattern for the whole of it. */
function notShelved(why: string): RegExp {
  return new RegExp(`^The workspace ${path} is not shelved: ${why}$`);
}

/** Puts in the trunk a repository that sits inside the project, at `vendor/library`, at the first commit of the project. */
async function withALibrary(): Promise<string> {
  const copy = join(folder, "copy");
  const at = await commitAt(project.repository, "refs/heads/main");
  await gitOutputWithFilesAllowed(folder, ["clone", "--quiet", project.repository, copy]);
  await gitOutput(copy, ["update-index", "--add", "--cacheinfo", `160000,${at},vendor/library`]);
  await gitOutput(copy, ["commit", "--quiet", "--message", "Add a library"]);
  await gitOutputWithFilesAllowed(copy, ["push", "--quiet", "origin", "HEAD:refs/heads/main"]);
  return at;
}

describe("a workspace that is not shelved, and says why", () => {
  it("is one where a git is at work, started by a boros that lives", async () => {
    await midway();
    const record = join(data, "boros-at-work", `12345.${process.pid}`);
    writeFileSync(record, "");

    await expect(workspaces.shelve(project, first)).rejects.toThrow(
      notShelved(`a git is at work in it, on record as 12345\\.${process.pid}\\.`),
    );
    expect(await leftOf()).toEqual(IN_ITS_FOLDER);

    rmSync(record);
    await workspaces.shelve(project, first);
    expect(await leftOf()).toEqual(SHELVED);
  });

  it.each([
    ["MERGE_HEAD"],
    ["CHERRY_PICK_HEAD"],
    ["REVERT_HEAD"],
    ["BISECT_LOG"],
    ["rebase-merge"],
    ["rebase-apply"],
    ["modules"],
  ])(
    "is one whose data holds %s: something is half done there, which a shelf does not keep",
    async (name) => {
      await midway();
      writeFileSync(join(data, name), "");

      await expect(workspaces.shelve(project, first)).rejects.toThrow(
        notShelved(`its data holds ${name}, which a shelf does not keep\\.`),
      );
      expect(await leftOf()).toEqual(IN_ITS_FOLDER);
    },
  );

  it("is one that holds a repository which a run made inside it: a commit would keep its name and none of its files", async () => {
    await midway();
    const inside = join(path, "tools", "inside");
    mkdirSync(inside, { recursive: true });
    await gitOutput(inside, ["init", "--quiet"]);
    writeFileSync(join(inside, "work.txt"), "committed only there\n");
    await commitLikeARun(inside, "Work that no commit of the stream holds");

    // What a workspace holds is never read into a commit while a run's own repository sits in it.
    await expect(workspaces.shelve(project, first)).rejects.toThrow(
      /^A run made a repository inside the workspace, at tools\/inside\. boros does not commit a repository inside the work of a stream\./,
    );
    expect((await leftOf()).shelf).toBe(false);
    expect(readFileSync(join(inside, "work.txt"), "utf8")).toBe("committed only there\n");
  });

  it("is one that holds a repository which its branch names, at the commit the branch names, once a run filled it", async () => {
    const at = await withALibrary();
    await midway();
    // The run fetches the library where the project keeps it, at the commit the project names, and works in it.
    const library = join(path, "vendor", "library");
    await gitOutputWithFilesAllowed(path, ["clone", "--quiet", project.repository, library]);
    await gitOutput(library, ["checkout", "--quiet", "--detach", at]);
    writeFileSync(join(library, "README.md"), "changed inside, in no commit\n");

    await expect(workspaces.shelve(project, first)).rejects.toThrow(
      notShelved("it holds a repository of its own, whose files no commit keeps, at vendor/library\\."),
    );
    expect((await leftOf()).shelf).toBe(false);
    expect(readFileSync(join(library, "README.md"), "utf8")).toBe("changed inside, in no commit\n");
  });

  it("is one in whose folder something writes while it is shelved: nothing is named, and the folder stays", async () => {
    await midway();
    const once = join(folder, "written-once");
    // Something writes a file after the folder was read, right when the commit of the shelf is made.
    const writes = `[ -e '${once}' ] || { touch '${once}'; echo late > '${path}/late.txt'; }`;
    unwatch = watchingGit(join(folder, "watching"), {
      after: `case "$*" in *"commit-tree"*) ${writes} ;; esac`,
    });

    await expect(workspaces.shelve(project, first)).rejects.toThrow(
      notShelved("something is writing in its folder, which holds other files than a moment ago\\."),
    );
    expect(await leftOf()).toEqual({ loose: "M README.md\n?? late.txt", shelf: false });

    // Given again once the folder is still, the order shelves it with what was written.
    await workspaces.shelve(project, first);
    await workspaces.reopen(project, first);
    expect(readFileSync(join(path, "late.txt"), "utf8")).toBe("late\n");
  });
});

describe("a project that holds a repository inside it, as its trunk has it", () => {
  it("has the workspaces of its streams shelved and brought back like any other, while nothing filled that repository", async () => {
    await withALibrary();
    const { path: other } = await workspaces.prepare(project, second);
    writeFileSync(join(other, "README.md"), "A shop, with a library.\n");

    await workspaces.shelve(project, second);
    expect(existsSync(other)).toBe(false);
    await workspaces.reopen(project, second);
    expect(await gitOutput(other, ["status", "--porcelain"])).toBe("M README.md");
    expect(readFileSync(join(other, "README.md"), "utf8")).toBe("A shop, with a library.\n");
  });
});

describe("a shelved stream whose branch someone moved meanwhile", () => {
  it("is not brought back: the shelf stays under its name, nothing is touched, and the order says both commits", async () => {
    const sealed = await midway();
    await workspaces.shelve(project, first);
    const tree = await gitOutput(project.repository, ["rev-parse", `${sealed}^{tree}`]);
    const byHand = await gitOutput(project.repository, ["commit-tree", tree, "-p", sealed, "-m", "By hand"]);
    await gitOutput(project.repository, ["update-ref", BRANCH, byHand]);

    for (const order of [() => workspaces.reopen(project, first), () => workspaces.prepare(project, first)]) {
      await expect(order()).rejects.toThrow(
        new RegExp(
          `^The workspace of boros/stream-1 is not brought back: its shelf stands on ${sealed}, and the branch was moved to ${byHand} since\\. The shelf is kept under ${SHELF}, and nothing was changed\\.$`,
        ),
      );
    }
    expect(await leftOf()).toEqual(SHELVED);
    expect(await commitAt(project.repository, BRANCH)).toBe(byHand);

    // Put back where the shelf stands, the branch gets its folder again.
    await gitOutput(project.repository, ["update-ref", BRANCH, sealed]);
    await workspaces.reopen(project, first);
    expect(await leftOf()).toEqual(IN_ITS_FOLDER);
  });
});
