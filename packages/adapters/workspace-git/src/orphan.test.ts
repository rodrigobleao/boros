import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Bound, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import type { Retries } from "./rebase.ts";
import { commitAt, createRepository, fileAt, subjectsOf, watchingGit } from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-orphan-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add a file" };
const BRANCH = `refs/heads/boros/${second}`;

let cases = 0;
let project: ProjectConfig;
let folder: string;
let workspaces: GitWorkspaces;
/** The waits that a rebase made before it tried again. They take no time. */
let waited: number[];
/** Takes away the program that a test put before git. */
let unwatch = () => {};

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  waited = [];
  const retries: Retries = { pausesMs: [1, 2], pause: async (ms) => waited.push(ms) };
  workspaces = new GitWorkspaces(join(folder, "workspaces"), retries);
});

afterEach(() => unwatch());

/** The second stream, sealed, with the first one already in the trunk: the trunk left it behind. */
async function behindTheTrunk() {
  const work = async (stream: typeof first, name: string, text: string) => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, name), text);
    return workspaces.seal(project, stream, label);
  };
  const trunk = await work(first, "model.txt", "12\n");
  const sealed = await work(second, "endpoint.txt", "GET /books");
  await workspaces.integrate(project, first, trunk);
  const { path } = await workspaces.locate(project, second);
  const gitDir = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
  const checkout: Bound = { gitDir, workTree: path };
  return { sealed, trunk, checkout };
}

/** A piece of shell for the program before git: it does something once, right before the branch is moved. */
function onceBeforeTheMove(what: string): string {
  const once = join(folder, "done-once");
  return `case "$*" in *"update-ref ${BRANCH} "*) [ -e '${once}' ] || { touch '${once}'; ${what}; } ;; esac`;
}

describe("a stream whose folder another git leaves on the trunk, off its branch", () => {
  it("is not said to be in the trunk when that happens right after the folder was put on its branch", async () => {
    const { sealed, trunk, checkout } = await behindTheTrunk();
    const once = join(folder, "left-on-the-trunk");
    // What the rebase of a dead boros did at its start: the folder on the trunk, the branch where it was.
    const leaveOnTheTrunk = `"$REAL_GIT" checkout --quiet --detach refs/heads/main; touch '${once}'`;
    unwatch = watchingGit(join(folder, "watching"), {
      after: `case "$*" in *"clean -ffd") [ -e '${once}' ] || { ${leaveOnTheTrunk}; } ;; esac`,
    });

    const outcome = await workspaces.integrate(project, second, sealed);
    expect(existsSync(once)).toBe(true);
    expect(outcome).toMatchObject({ kind: "rebased" });
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(trunk);
    if (outcome.kind !== "rebased") return;
    expect(await commitAt(project.repository, BRANCH)).toBe(outcome.head);
    expect(readFileSync(join(checkout.workTree, "endpoint.txt"), "utf8")).toBe("GET /books");
    expect(await gitOutput(checkout.workTree, ["symbolic-ref", "HEAD"], checkout)).toBe(BRANCH);
  });

  it("is not said to be in the trunk when the folder was left there before the order came", async () => {
    const { sealed, trunk, checkout } = await behindTheTrunk();
    await gitOutput(checkout.workTree, ["checkout", "--quiet", "--detach", "refs/heads/main"], checkout);

    const outcome = await workspaces.integrate(project, second, sealed);
    expect(outcome).toMatchObject({ kind: "rebased" });
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(trunk);
    expect(readFileSync(join(checkout.workTree, "endpoint.txt"), "utf8")).toBe("GET /books");
  });
});

describe("a stream that is put on top of the trunk", () => {
  it("has its folder on its branch at every step, and no rebase of git is begun in it", async () => {
    const { sealed, checkout } = await behindTheTrunk();
    const seen = join(folder, "seen.txt");
    // Before each call: what git is asked, where the folder is, and what a rebase would keep in its data.
    const where = `GIT_DIR='${checkout.gitDir}' "$REAL_GIT" symbolic-ref -q HEAD || echo on no branch`;
    const state = `ls '${checkout.gitDir}' | grep -i -e rebase -e merge | tr '\\n' ' '`;
    unwatch = watchingGit(join(folder, "watching"), {
      before: `echo "$5 $6 on $(${where}) with [$(${state})]" >> '${seen}'`,
    });

    expect(await workspaces.integrate(project, second, sealed)).toMatchObject({ kind: "rebased" });
    unwatch();
    const calls = readFileSync(seen, "utf8").trim().split("\n");
    expect(calls.filter((call) => !call.endsWith(` on ${BRANCH} with []`))).toEqual([]);
    // The only rebase that is asked of git is to give one up, in case someone left one.
    expect(calls.filter((call) => call.startsWith("rebase") && !call.startsWith("rebase --abort "))).toEqual(
      [],
    );
    expect(calls.filter((call) => /^(checkout|switch|cherry-pick|merge) /.test(call))).toEqual([]);
    expect(calls.some((call) => call.startsWith("merge-tree "))).toBe(true);
    expect(calls.some((call) => call.startsWith("update-ref "))).toBe(true);
    expect(await gitOutput(checkout.workTree, ["symbolic-ref", "HEAD"], checkout)).toBe(BRANCH);
  });

  it("is rebased where another git put its branch, when that git made the same move first", async () => {
    const { sealed, trunk, checkout } = await behindTheTrunk();
    // What the rebase comes to. The branch is then put back, as if it were still to be done.
    const done = await workspaces.integrate(project, second, sealed);
    if (done.kind !== "rebased") throw new Error(`The stream was not rebased: ${done.kind}.`);
    await gitOutput(project.repository, ["update-ref", BRANCH, sealed]);
    unwatch = watchingGit(join(folder, "watching"), {
      before: onceBeforeTheMove(`"$REAL_GIT" update-ref ${BRANCH} ${done.head} ${sealed}`),
    });

    expect(await workspaces.integrate(project, second, sealed)).toEqual(done);
    expect(waited).toEqual([]);
    expect(await commitAt(project.repository, BRANCH)).toBe(done.head);
    expect(await commitAt(project.repository, `${BRANCH}~1`)).toBe(trunk);
    expect(await gitOutput(checkout.workTree, ["status", "--porcelain"], checkout)).toBe("");
    expect(await gitOutput(checkout.workTree, ["rev-parse", "HEAD"], checkout)).toBe(done.head);
  });

  it("does not write over a branch that another git moved elsewhere: it is done again from there", async () => {
    const { sealed, trunk, checkout } = await behindTheTrunk();
    // A commit on top of the stream, which the branch is not at yet.
    writeFileSync(join(checkout.workTree, "later.txt"), "sealed later\n");
    const later = await workspaces.seal(project, second, { ...label, step: 1, title: "Add it later" });
    await gitOutput(project.repository, ["update-ref", BRANCH, sealed]);
    unwatch = watchingGit(join(folder, "watching"), {
      before: onceBeforeTheMove(`"$REAL_GIT" update-ref ${BRANCH} ${later} ${sealed}`),
    });

    const outcome = await workspaces.integrate(project, second, sealed);
    expect(outcome).toMatchObject({ kind: "rebased" });
    expect(waited).toEqual([1]);
    const head = await commitAt(project.repository, BRANCH);
    expect(outcome).toEqual({ kind: "rebased", head });
    expect((await subjectsOf(project.repository, head)).slice(0, 2)).toEqual(["Add it later", "Add a file"]);
    expect(await commitAt(project.repository, `${head}~2`)).toBe(trunk);
    expect(await fileAt(project.repository, head, "later.txt")).toBe("sealed later");
    expect(readFileSync(join(checkout.workTree, "later.txt"), "utf8")).toBe("sealed later\n");
  });

  it("fails, and is not said to conflict, when git could not put a commit on the trunk for another reason", async () => {
    const { sealed, trunk, checkout } = await behindTheTrunk();
    unwatch = watchingGit(join(folder, "watching"), {
      before: 'case "$5" in merge-tree) echo "fatal: failure to merge" >&2; exit 128 ;; esac',
    });

    await expect(workspaces.integrate(project, second, sealed)).rejects.toThrow(
      new RegExp(
        `^The commit ${sealed} could not be made again on ${trunk}\\. Git said: fatal: failure to merge$`,
      ),
    );
    expect(waited).toEqual([]);
    expect(await commitAt(project.repository, BRANCH)).toBe(sealed);
    expect(await gitOutput(checkout.workTree, ["status", "--porcelain"], checkout)).toBe("");
  });
});

describe("a workspace whose files cannot be put as its branch has them", () => {
  it("is not sent back to the gates, which would judge files that are not the commit", async () => {
    const { sealed, trunk, checkout } = await behindTheTrunk();
    const notOnIt =
      /^The workspace is not on boros\/stream-2 with nothing loose\. Git said: ## boros\/stream-2\n.*endpoint\.txt/s;
    // A check rewrote a file of the commit, and left the folder so that nothing in it can be written.
    writeFileSync(join(checkout.workTree, "endpoint.txt"), "rewritten by a check");
    chmodSync(checkout.workTree, 0o555);
    try {
      await expect(workspaces.integrate(project, second, sealed)).rejects.toThrow(notOnIt);
      expect(await commitAt(project.repository, "refs/heads/main")).toBe(trunk);
      // The branch is on top of the trunk by now, and the folder still is not as the branch has it.
      expect(await commitAt(project.repository, `${BRANCH}~1`)).toBe(trunk);
      await expect(workspaces.integrate(project, second, sealed)).rejects.toThrow(notOnIt);
    } finally {
      chmodSync(checkout.workTree, 0o755);
    }

    const head = await commitAt(project.repository, BRANCH);
    expect(await workspaces.integrate(project, second, sealed)).toEqual({ kind: "rebased", head });
    expect(readFileSync(join(checkout.workTree, "endpoint.txt"), "utf8")).toBe("GET /books");
    expect(readFileSync(join(checkout.workTree, "model.txt"), "utf8")).toBe("12\n");
  });
});
