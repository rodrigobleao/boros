import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema, type SealLabel } from "@boros/application";
import { type CommitId, CommitIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Bound, gitOutput } from "./git.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { commitAt, createRepository, fileAt, parentsIn, writtenIn } from "./testing/index.ts";

/** Each of these tests runs a real git a few dozen times, beside the whole suite. */
vi.setConfig({ testTimeout: 30_000 });

const root = mkdtempSync(join(tmpdir(), "boros-replay-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const third = StreamIdSchema.parse("stream-3");
const BRANCH = `refs/heads/boros/${second}`;

function labelOf(step: number, title: string, attempt = 1): SealLabel {
  return { ask: step * 10 + attempt, step, attempt, title, madeBy: "claude / fable" };
}

let cases = 0;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  const folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** Writes files in the workspace of a stream as it is, and seals the step. */
async function step(stream: typeof first, files: Record<string, string>, label: SealLabel) {
  const { path } = await workspaces.reopen(project, stream);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
  return workspaces.seal(project, stream, label);
}

/** Other work gets into the trunk first: it adds `model.txt`. Answers the commit the trunk is at then. */
async function trunkMoves() {
  const commit = await step(first, { "model.txt": "a book\n" }, labelOf(0, "Add the model"));
  expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
  return commit;
}

/** The workspace of the second stream, as boros knows it. */
async function checkoutOfSecond(): Promise<Bound> {
  const { path } = await workspaces.locate(project, second);
  return { gitDir: await gitOutput(path, ["rev-parse", "--absolute-git-dir"]), workTree: path };
}

/** Takes the second stream to the trunk, which left it behind, and answers where its branch is then. */
async function rebased(verified: CommitId) {
  const outcome = await workspaces.integrate(project, second, verified);
  if (outcome.kind !== "rebased") throw new Error(`The stream was not rebased: ${outcome.kind}.`);
  expect(await commitAt(project.repository, BRANCH)).toBe(outcome.head);
  return outcome.head;
}

describe("a stream of several steps that the trunk left behind", () => {
  it("has each of its commits made again on top of the trunk, saying the same, each on the one before", async () => {
    const fork = await commitAt(project.repository, "refs/heads/main");
    await step(second, { "notes.txt": "one\n" }, labelOf(0, "Write the notes"));
    // A step that changes the line that the step before wrote: it only fits on top of that step.
    await step(
      second,
      { "notes.txt": "one, read again\n", "endpoint.txt": "GET /books\n" },
      labelOf(1, "Add it"),
    );
    const sealed = await step(second, { "prices.txt": "10\n11\n" }, labelOf(2, "Add a price"));
    const before = await writtenIn(project.repository, `${fork}..${sealed}`);
    const trunk = await trunkMoves();

    const head = await rebased(sealed);
    expect(await writtenIn(project.repository, `${trunk}..${head}`)).toEqual(before);
    expect(before.map((lines) => lines.at(-1))).toEqual([
      "Boros-Model: claude / fable",
      "Boros-Model: claude / fable",
      "Boros-Model: claude / fable",
    ]);
    const [one = [], two = [], three = []] = await parentsIn(project.repository, `${trunk}..${head}`);
    expect([one, two, three]).toEqual([
      [one[0], trunk],
      [two[0], one[0]],
      [head, two[0]],
    ]);
    expect(await fileAt(project.repository, head, "notes.txt")).toBe("one, read again");
    expect(await fileAt(project.repository, head, "model.txt")).toBe("a book");
    expect(await fileAt(project.repository, `${head}~1`, "prices.txt")).toBe("10");
  });

  it("is still known to be sealed, and its next step still goes where the last one ended", async () => {
    await step(second, { "notes.txt": "one\n" }, labelOf(0, "Write the notes"));
    const sealed = await step(second, { "endpoint.txt": "GET /books\n" }, labelOf(1, "Add the endpoint"));
    await trunkMoves();
    const head = await rebased(sealed);
    const { workTree } = await checkoutOfSecond();

    // The seal of the last step is asked again, as after a death: it is found in the commit made again.
    writeFileSync(join(workTree, "late.txt"), "written after the seal\n");
    expect(await workspaces.seal(project, second, labelOf(1, "Add the endpoint"))).toBe(head);
    expect(await commitAt(project.repository, BRANCH)).toBe(head);
    // The same step sealed again after a review takes the place of its commit, on the step before.
    const again = await step(
      second,
      { "endpoint.txt": "GET /books/all\n" },
      labelOf(1, "Add the endpoint", 2),
    );
    expect(await commitAt(project.repository, `${again}~1`)).toBe(
      await commitAt(project.repository, `${head}~1`),
    );
    // And the step after it goes on top.
    const next = await step(second, { "more.txt": "more\n" }, labelOf(2, "Add more"));
    expect(await commitAt(project.repository, `${next}~1`)).toBe(again);
  });

  it("keeps who wrote each commit and both its dates, so the same rebase gives the same commit", async () => {
    const { path } = await workspaces.prepare(project, second);
    writeFileSync(join(path, "endpoint.txt"), "GET /books\n");
    await gitOutput(path, ["add", "--all"]);
    const by = {
      GIT_AUTHOR_NAME: "Someone Else",
      GIT_AUTHOR_EMAIL: "else@example.com",
      GIT_AUTHOR_DATE: "2001-02-03T04:05:06+07:00",
      GIT_COMMITTER_DATE: "2002-03-04T05:06:07-03:00",
    };
    await gitOutput(path, ["commit", "--quiet", "-m", "Add the endpoint\n\nBy hand."], undefined, by);
    const theirs = await commitAt(project.repository, BRANCH);
    const trunk = await trunkMoves();

    const head = await rebased(CommitIdSchema.parse(theirs));
    expect(await writtenIn(project.repository, `${trunk}..${head}`)).toEqual([
      [
        "Someone Else <else@example.com>",
        "2001-02-03T04:05:06+07:00",
        "2002-03-04T05:06:07-03:00",
        "Add the endpoint",
        "",
        "By hand.",
      ],
    ]);
    // Put back where it was and rebased again, it is the same commit: nothing of the moment is in it.
    await gitOutput(project.repository, ["update-ref", BRANCH, theirs]);
    expect(await rebased(CommitIdSchema.parse(theirs))).toBe(head);
  });

  it("follows the first parent of a commit that merged other work in, which comes with that commit", async () => {
    await step(second, { "notes.txt": "one\n" }, labelOf(0, "Write the notes"));
    await step(third, { "side.txt": "from the side\n" }, labelOf(0, "Work on the side"));
    const { path } = await workspaces.locate(project, second);
    await gitOutput(path, ["merge", "--quiet", "--no-ff", "-m", "Take the side in", `boros/${third}`]);
    const merge = await commitAt(project.repository, BRANCH);
    const trunk = await trunkMoves();

    const head = await rebased(CommitIdSchema.parse(merge));
    const made = await writtenIn(project.repository, `${trunk}..${head}`);
    expect(made.map((lines) => lines[3])).toEqual(["Write the notes", "Take the side in"]);
    expect(await parentsIn(project.repository, `${trunk}..${head}`)).toEqual([
      [await commitAt(project.repository, `${head}~1`), trunk],
      [head, await commitAt(project.repository, `${head}~1`)],
    ]);
    expect(await fileAt(project.repository, head, "side.txt")).toBe("from the side");
    expect(await fileAt(project.repository, head, "notes.txt")).toBe("one");
  });
});

describe("a stream whose work the trunk already holds", () => {
  it("loses the step whose change is in the trunk, and keeps the others", async () => {
    await step(second, { "model.txt": "a book\n" }, labelOf(0, "Add the model too"));
    const sealed = await step(second, { "endpoint.txt": "GET /books\n" }, labelOf(1, "Add the endpoint"));
    const trunk = await trunkMoves();

    const head = await rebased(sealed);
    const made = await writtenIn(project.repository, `${trunk}..${head}`);
    expect(made.map((lines) => lines[3])).toEqual(["Add the endpoint"]);
    expect(await commitAt(project.repository, `${head}~1`)).toBe(trunk);
  });

  it("ends on the trunk when all of it is there, and is then said to be in it", async () => {
    const sealed = await step(second, { "model.txt": "a book\n" }, labelOf(0, "Add the model too"));
    const trunk = await trunkMoves();

    expect(await rebased(sealed)).toBe(trunk);
    expect(await workspaces.integrate(project, second, trunk)).toEqual({ kind: "merged", commit: trunk });
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(trunk);
  });
});

describe("a stream that changed the same lines as the trunk, in one of its steps", () => {
  it("is left as it was: its branch, its folder and where the folder is, with no rebase begun in it", async () => {
    await step(second, { "notes.txt": "one\n" }, labelOf(0, "Write the notes"));
    const sealed = await step(second, { "model.txt": "another book\n" }, labelOf(1, "Add another model"));
    await trunkMoves();
    const checkout = await checkoutOfSecond();
    const kept = () => readdirSync(checkout.gitDir).sort();
    const before = kept();

    expect(await workspaces.integrate(project, second, sealed)).toEqual({ kind: "conflict" });
    expect(await commitAt(project.repository, BRANCH)).toBe(sealed);
    expect(await gitOutput(checkout.workTree, ["symbolic-ref", "HEAD"], checkout)).toBe(BRANCH);
    expect(await gitOutput(checkout.workTree, ["status", "--porcelain"], checkout)).toBe("");
    expect(readFileSync(join(checkout.workTree, "model.txt"), "utf8")).toBe("another book\n");
    expect(kept()).toEqual(before);
    expect(kept().filter((name) => /rebase|merge|pick/i.test(name))).toEqual([]);
  });
});
