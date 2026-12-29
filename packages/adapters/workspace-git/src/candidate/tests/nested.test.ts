import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CandidateRefused, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { git, gitOutput } from "../../shared/git.ts";
import {
  changeInside,
  commitAt,
  commitLikeARun,
  createRepository,
  fileAt,
  nestedRepository,
} from "../../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-nested-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const other = StreamIdSchema.parse("stream-2");
const round = EffectIdSchema.parse("round-1");
const next = EffectIdSchema.parse("round-2");
const label = { ask: 1, step: 0, attempt: 1, title: "Add the book model" };
const KEPT = "refs/boros/candidate/boros/stream-1";

/** What boros says of a workspace in which a run made repositories at these paths. */
const refusalOf = (paths: string) =>
  `A run made a repository inside the workspace, at ${paths}. boros does not commit a repository inside the work of a stream. Remove that folder, or what makes it a repository: the \`.git\` in it, and the folder that holds its data when that is elsewhere in the workspace. What the work needs of it stays as plain files.`;

let cases = 0;
let folder: string;
let marker: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  marker = join(folder, "ran.txt");
  const repository = await createRepository(folder, { "README.md": "A shop.\n", ".gitignore": "vendor/\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

/** What a commit holds at a path, as git lists it: nothing when it holds nothing there. */
function entryOf(commit: string, path: string): Promise<string> {
  return gitOutput(project.repository, ["ls-tree", commit, "--", path]);
}

/** Why a workspace gave no candidate, or sealed nothing. */
async function refused(asked: Promise<unknown>): Promise<unknown> {
  return asked.then(
    () => "It was not refused.",
    (thrown: unknown) => thrown,
  );
}

describe("a workspace in which a run made a repository of its own", () => {
  it("gives no candidate, says where the repository is and what to do, and runs nothing it names", async () => {
    const { path } = await workspaces.prepare(project, stream);
    await nestedRepository(path, marker);
    // One more, with no commit and its data in a folder named `.git`, and plain files around both.
    mkdirSync(join(path, "tools", "inner"), { recursive: true });
    await gitOutput(join(path, "tools", "inner"), ["init", "--quiet"]);
    writeFileSync(join(path, "tools", "plain.txt"), "a file like any other");
    writeFileSync(join(path, "zebra.txt"), "listed after both");
    changeInside(path);

    const why = await refused(workspaces.candidate(project, stream, round));
    expect(why).toBeInstanceOf(CandidateRefused);
    expect(why).toMatchObject({ message: refusalOf("sub, tools/inner") });
    expect((await git(project.repository, ["rev-parse", KEPT])).ok).toBe(false);
    const data = await gitOutput(path, ["rev-parse", "--absolute-git-dir"]);
    expect(existsSync(join(data, "candidate.index"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("gives none either when the run told the git of the workspace to take the repository in", async () => {
    const { path } = await workspaces.prepare(project, stream);
    await nestedRepository(path, marker);
    // The index of the workspace now holds a link to it. What boros commits is not worked out there.
    await gitOutput(path, ["add", "--all"]);

    const why = await refused(workspaces.candidate(project, stream, round));
    expect(why).toMatchObject({ message: refusalOf("sub") });
  });

  it("is not sealed when no round of gates took a candidate before, and its branch stays where it was", async () => {
    const { path } = await workspaces.prepare(project, stream);
    const before = await commitAt(project.repository, "refs/heads/boros/stream-1");
    await nestedRepository(path, marker);
    changeInside(path);

    const why = await refused(workspaces.seal(project, stream, label));
    expect(why).toBeInstanceOf(CandidateRefused);
    expect(why).toMatchObject({ message: refusalOf("sub") });
    expect(await commitAt(project.repository, "refs/heads/boros/stream-1")).toBe(before);
    expect(existsSync(marker)).toBe(false);
  });

  it("gives a candidate once the run took the repository away, with its files as plain files", async () => {
    const { path } = await workspaces.prepare(project, stream);
    await nestedRepository(path, marker);
    await refused(workspaces.candidate(project, stream, round));
    rmSync(join(path, "sub", ".git"));
    rmSync(join(path, "store"), { recursive: true });

    const { commit } = await workspaces.candidate(project, stream, next);
    expect(await fileAt(project.repository, commit, "sub/inner.txt")).toBe("written by a run");
    expect(await entryOf(commit, "store")).toBe("");
  });

  it("gives a candidate that holds nothing of a repository in a folder that the project ignores", async () => {
    const { path } = await workspaces.prepare(project, stream);
    mkdirSync(join(path, "vendor"));
    await nestedRepository(path, marker, { inner: "vendor/tool", data: "vendor/store" });
    writeFileSync(join(path, "model.txt"), "a book");
    changeInside(path, "vendor/tool");

    const { commit } = await workspaces.candidate(project, stream, round);
    expect(await fileAt(project.repository, commit, "model.txt")).toBe("a book");
    expect(await entryOf(commit, "vendor")).toBe("");
    expect(existsSync(marker)).toBe(false);
  });
});

/**
 * A workspace whose last commit holds a link to a repository that lies in it: the run made the
 * repository and committed by itself, which the git of its folder lets it do. The files of the
 * project are told to go through the filter that the repository inside names a program for.
 */
async function linked(of = stream): Promise<string> {
  const { path } = await workspaces.prepare(project, of);
  await nestedRepository(path, marker);
  writeFileSync(join(path, ".gitattributes"), "* filter=planted\n");
  await commitLikeARun(path, "Take a repository in");
  changeInside(path);
  return path;
}

describe("a workspace whose last commit holds a link to a repository inside it", () => {
  it("gives a candidate with the link as that commit has it, and starts no git inside the repository", async () => {
    const path = await linked();
    const before = await entryOf("refs/heads/boros/stream-1", "sub");
    expect(before).toMatch(/^160000 commit [0-9a-f]+\tsub$/);
    writeFileSync(join(path, "model.txt"), "a book");

    const { commit } = await workspaces.candidate(project, stream, round);
    expect(await entryOf(commit, "sub")).toBe(before);
    // The filter that the files of the project name is defined by the repository inside only: nothing ran it.
    expect(await fileAt(project.repository, commit, "model.txt")).toBe("a book");
    expect(existsSync(marker)).toBe(false);
  });

  it("gives the same when the run took the link out of the index of the workspace", async () => {
    const path = await linked();
    const before = await entryOf("refs/heads/boros/stream-1", "sub");
    // The git of the run looks into the repository for this, in the sandbox of the run.
    await gitOutput(path, ["rm", "--cached", "--quiet", "sub"]);
    rmSync(marker, { force: true });
    changeInside(path);

    const { commit } = await workspaces.candidate(project, stream, round);
    expect(await entryOf(commit, "sub")).toBe(before);
    expect(existsSync(marker)).toBe(false);
  });

  it("is sealed, and put on top of a trunk that moved, with no git started inside the repository", async () => {
    const elsewhere = await workspaces.prepare(project, other);
    writeFileSync(join(elsewhere.path, "endpoint.txt"), "GET /books");
    const endpoint = await workspaces.seal(project, other, { ...label, title: "Add the endpoint" });
    const path = await linked();
    writeFileSync(join(path, "model.txt"), "a book");
    await workspaces.candidate(project, stream, round);
    const sealed = await workspaces.seal(project, stream, label);
    expect(existsSync(marker)).toBe(false);
    await workspaces.integrate(project, other, endpoint);
    changeInside(path);

    // The folder is asked whether it holds its branch and nothing else, which is where git would ask the repository inside.
    const rebased = await workspaces.integrate(project, stream, sealed);
    expect(rebased.kind).toBe("rebased");
    expect(existsSync(marker)).toBe(false);
  });

  it("is prepared again without a git inside the repository, also when the repository of boros says to work in those", async () => {
    const path = await linked();
    const named = '[submodule "sub"]\n\tpath = sub\n\turl = https://example.com/sub.git\n';
    writeFileSync(join(path, ".gitmodules"), named);
    await gitOutput(project.repository, ["config", "submodule.recurse", "true"]);
    await gitOutput(project.repository, ["config", "submodule.active", "."]);

    await workspaces.prepare(project, stream);
    expect(existsSync(join(path, ".gitmodules"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("has the link in the patch of its candidate and in what its change is counted as", async () => {
    await linked();
    const { commit, patch } = await workspaces.candidate(project, stream, round);

    expect(readFileSync(patch, "utf8")).toMatch(/^\+Subproject commit [0-9a-f]+$/m);
    const change = await workspaces.changes(project, stream, commit);
    expect(change.paths).toContain("sub");
  });

  it("has the link among the paths that its step changed, as its change has it", async () => {
    await linked();
    const sealed = await workspaces.seal(project, stream, label);
    const { paths } = await workspaces.changes(project, stream, sealed);

    expect(paths).toContain("sub");
    expect(await workspaces.pathsChangedBySeal(project, stream, label.ask)).toEqual(paths);
    expect(existsSync(marker)).toBe(false);
  });
});
