import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Bound, git, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { type Retries, rebaseOn } from "./rebase.ts";
import { commitAt, createRepository } from "./testing/index.ts";

/**
 * Each of these tests runs a real git a few dozen times, and the whole suite runs beside them: the
 * time a test gets by default is too short for the slowest of them on a busy machine.
 */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-rebase-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add a file" };
const BRANCH = `boros/${second}`;

/**
 * Waits that take no time, and say how many there were. `meanwhile` is what happens in the world
 * during a wait: another git lets go of the folder, or finishes what it was doing.
 */
function waits(count: number, meanwhile: (wait: number) => unknown = () => {}) {
  const made: number[] = [];
  const retries: Retries = {
    pausesMs: Array.from({ length: count }, (_, index) => index + 1),
    pause: async (ms) => {
      made.push(ms);
      await meanwhile(made.length);
    },
  };
  return { retries, made };
}

let cases = 0;
let project: ProjectConfig;
let folder: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
});

/**
 * The second stream, sealed, with the first one already in the trunk: its next step is a rebase.
 * `lock` is the lock of its branch. boros removes the locks that a dead git left the first time it
 * works in a workspace, and never after: a test puts this one there later, as a git that is alive would.
 */
async function behindTheTrunk(retries?: Retries, file = "endpoint.txt", content = "GET /books") {
  const workspaces = new GitWorkspaces(join(folder, "workspaces"), retries);
  const work = async (stream: typeof first, name: string, text: string) => {
    const { path } = await workspaces.prepare(project, stream);
    writeFileSync(join(path, name), text);
    return workspaces.seal(project, stream, label);
  };
  const trunk = await work(first, file === "prices.txt" ? "prices.txt" : "model.txt", "12\n");
  const sealed = await work(second, file, content);
  await workspaces.integrate(project, first, trunk);
  const { path } = await workspaces.locate(project, second);
  const gitDir = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
  const checkout: Bound = { gitDir, workTree: path };
  const lock = join(project.repository, "refs", "heads", `${BRANCH}.lock`);
  return { workspaces, sealed, trunk, checkout, lock };
}

/** Where the workspace is: its branch, its commit, and whether anything in it is loose. */
async function settled(checkout: Bound) {
  return {
    branch: await gitOutput(checkout.workTree, ["branch", "--show-current"], checkout),
    head: await gitOutput(checkout.workTree, ["rev-parse", "HEAD"], checkout),
    loose: await gitOutput(checkout.workTree, ["status", "--porcelain"], checkout),
  };
}

describe("a stream whose folder another git still holds when it is rebased", () => {
  it("is rebased once the other git lets go, and is not called a conflict", async () => {
    const { retries, made } = waits(3, () => rmSync(lock));
    const { workspaces, sealed, lock } = await behindTheTrunk(retries);
    writeFileSync(lock, "");

    const outcome = await workspaces.integrate(project, second, sealed);
    expect(outcome).toMatchObject({ kind: "rebased" });
    expect(made).toEqual([1]);
    if (outcome.kind !== "rebased") return;
    expect(outcome.head).not.toBe(sealed);
    expect(await workspaces.integrate(project, second, outcome.head)).toMatchObject({ kind: "merged" });
  });

  it("is tried once more after the last wait", async () => {
    const { retries, made } = waits(3, (wait) => wait === 3 && rmSync(lock));
    const { checkout, lock } = await behindTheTrunk();
    writeFileSync(lock, "");

    expect(await rebaseOn(checkout, BRANCH, "main", retries)).toBe("rebased");
    expect(made).toEqual([1, 2, 3]);
  });

  it("is found rebased when the other git finished that rebase in the meantime", async () => {
    const { retries } = waits(1, async () => {
      rmSync(lock);
      await gitOutput(checkout.workTree, ["rebase", "--quiet", "main"], checkout);
    });
    const { checkout, lock, trunk, sealed } = await behindTheTrunk();
    writeFileSync(lock, "");

    expect(await rebaseOn(checkout, BRANCH, "main", retries)).toBe("rebased");
    expect((await git(checkout.workTree, ["merge-base", "--is-ancestor", trunk, "HEAD"], checkout)).ok).toBe(
      true,
    );
    const after = await settled(checkout);
    expect(after).toMatchObject({ branch: BRANCH, loose: "" });
    expect(after.head).not.toBe(sealed);
  });

  it("fails the order to enter the trunk when the folder never works: the stream is not said to conflict", async () => {
    const { retries, made } = waits(2);
    const { workspaces, sealed, checkout, lock, trunk } = await behindTheTrunk(retries);
    writeFileSync(lock, "");

    await expect(workspaces.integrate(project, second, sealed)).rejects.toThrow(
      /could not be put on top of refs\/heads\/main, and not for a conflict\. Git said: .*stream-2\.lock/s,
    );
    expect(made).toEqual([1, 2]);
    expect(await commitAt(project.repository, "main")).toBe(trunk);
    // Nothing of the stream was lost: it is on its branch as it was sealed, and gets in once the folder works.
    expect(await settled(checkout)).toEqual({ branch: BRANCH, head: sealed, loose: "" });
    rmSync(lock);
    expect(await workspaces.integrate(project, second, sealed)).toMatchObject({ kind: "rebased" });
  });
});

describe("a stream that changed the same lines as the trunk", () => {
  it("is a conflict at once, with no waiting, and is left on its branch as it was sealed", async () => {
    const { retries, made } = waits(3);
    const { checkout, sealed } = await behindTheTrunk(retries, "prices.txt", "8\n");

    expect(await rebaseOn(checkout, BRANCH, "main", retries)).toBe("conflict");
    expect(made).toEqual([]);
    expect(await settled(checkout)).toEqual({ branch: BRANCH, head: sealed, loose: "" });
  });
});

describe("a stream that nothing holds", () => {
  it("is rebased at the first try, and has nothing to do when it is asked again", async () => {
    const { retries, made } = waits(3);
    const { checkout, sealed } = await behindTheTrunk();

    expect(await rebaseOn(checkout, BRANCH, "main", retries)).toBe("rebased");
    const once = await settled(checkout);
    expect(once).toMatchObject({ branch: BRANCH, loose: "" });
    expect(once.head).not.toBe(sealed);
    expect(await rebaseOn(checkout, BRANCH, "main", retries)).toBe("rebased");
    expect(await settled(checkout)).toEqual(once);
    expect(made).toEqual([]);
  });
});

describe("a workspace whose folder changed while a rebase waited", () => {
  it("is put back on its branch before the next try, so that the branch is what is rebased", async () => {
    const { retries } = waits(1, async () => {
      // The other git lets go, and leaves the folder on no branch.
      rmSync(lock);
      await gitOutput(checkout.workTree, ["checkout", "--quiet", "--detach"], checkout);
    });
    const { checkout, lock, sealed } = await behindTheTrunk();
    writeFileSync(lock, "");

    expect(await rebaseOn(checkout, BRANCH, "main", retries)).toBe("rebased");
    const after = await settled(checkout);
    expect(after).toMatchObject({ branch: BRANCH, loose: "" });
    expect(after.head).not.toBe(sealed);
    expect(await gitOutput(project.repository, ["rev-parse", `refs/heads/${BRANCH}`])).toBe(after.head);
  });
});

describe("a workspace with something loose in it after its step was sealed", () => {
  it("goes to the trunk as it was sealed: what a check wrote over a file of the commit is not in the way", async () => {
    const { workspaces, checkout, sealed } = await behindTheTrunk(waits(0).retries);
    // A check that rewrites a file it reads, as one that formats does. Git refuses to rebase over it.
    writeFileSync(join(checkout.workTree, "README.md"), "rewritten by a check\n");

    const outcome = await workspaces.integrate(project, second, sealed);
    expect(outcome).toMatchObject({ kind: "rebased" });
    expect(await settled(checkout)).toMatchObject({ branch: BRANCH, loose: "" });
    expect(await gitOutput(checkout.workTree, ["show", "HEAD:README.md"], checkout)).toBe("A shop.");
  });
});

describe("a workspace that a dead git left off its branch", () => {
  it("is put back on it before the stream is taken to the trunk, so that the branch is what gets in", async () => {
    const { workspaces, checkout, sealed, lock } = await behindTheTrunk(waits(0).retries);
    // A rebase that did everything but move the branch, which was held: the folder is on no branch.
    writeFileSync(lock, "");
    expect((await git(checkout.workTree, ["rebase", "--quiet", "main"], checkout)).ok).toBe(false);
    rmSync(lock);
    expect((await settled(checkout)).branch).toBe("");

    const outcome = await workspaces.integrate(project, second, sealed);
    expect(outcome).toMatchObject({ kind: "rebased" });
    const after = await settled(checkout);
    expect(after).toMatchObject({ branch: BRANCH, loose: "" });
    expect(outcome).toEqual({ kind: "rebased", head: after.head });
    expect(existsSync(join(checkout.workTree, "endpoint.txt"))).toBe(true);
  });
});

describe("a workspace that is put on top of the trunk with what a gate left in it", () => {
  it("loses it, so the round that follows judges the rebased commit and nothing else", async () => {
    const { workspaces, sealed, checkout } = await behindTheTrunk();
    const { workTree } = checkout;
    // The project ignores what is installed, by the list that the repository keeps.
    mkdirSync(join(project.repository, "info"), { recursive: true });
    writeFileSync(join(project.repository, "info", "exclude"), "installed/\n");
    mkdirSync(join(workTree, "installed"));
    writeFileSync(join(workTree, "installed", "package.txt"), "of the machine\n");
    mkdirSync(join(workTree, "reports", "nested"), { recursive: true });
    writeFileSync(join(workTree, "reports", "coverage.txt"), "of an earlier round\n");
    await gitOutput(join(workTree, "reports", "nested"), ["init", "--quiet"]);

    const outcome = await workspaces.integrate(project, second, sealed);
    if (outcome.kind !== "rebased") throw new Error(`The stream was not rebased: ${outcome.kind}.`);

    expect(existsSync(join(workTree, "reports"))).toBe(false);
    expect(existsSync(join(workTree, "installed", "package.txt"))).toBe(true);
    const { commit } = await workspaces.candidate(project, second, EffectIdSchema.parse("round-2"));
    const treeOf = (of: string) => commitAt(project.repository, `${of}^{tree}`);
    expect(await treeOf(commit)).toBe(await treeOf(outcome.head));
    expect(await commitAt(project.repository, `${commit}~1`)).toBe(outcome.head);
  });

  it("is not stopped by a file that was left at a path that the trunk adds", async () => {
    const { workspaces, sealed, checkout } = await behindTheTrunk(waits(0).retries);
    // The trunk took `model.txt` in from the other stream, and a gate left a file of that name here.
    writeFileSync(join(checkout.workTree, "model.txt"), "left by a gate\n");

    expect(await workspaces.integrate(project, second, sealed)).toMatchObject({ kind: "rebased" });
    expect(readFileSync(join(checkout.workTree, "model.txt"), "utf8")).toBe("12\n");
    expect((await settled(checkout)).loose).toBe("");
  });
});
