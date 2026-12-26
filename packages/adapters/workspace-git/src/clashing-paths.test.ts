import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, type StreamId, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkoutAt } from "./checkout.ts";
import { GitWorkspaces } from "./git-workspaces.ts";
import { markedRecord } from "./marks.ts";
import { commitAt, createRepository, watchingGit } from "./testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-clashing-paths-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const BRANCH = `refs/heads/boros/${second}`;
const LOCK = "pnpm-lock.yaml";
const STARTING_FILES = {
  "prices.txt": "10\n",
  "model.txt": "a book\n",
  [LOCK]: "lock: 1\n",
  "shop/one.txt": "one\n",
  "shop/two.txt": "two\n",
};

type ChangeInFolder = (folder: string) => void;

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let unwatch = () => {};
afterEach(() => unwatch());

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, STARTING_FILES);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, generated: [LOCK] });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
});

const writing =
  (files: Readonly<Record<string, string>>): ChangeInFolder =>
  (path) => {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(path, name), content);
  };

const moving =
  (from: string, to: string): ChangeInFolder =>
  (path) =>
    renameSync(join(path, from), join(path, to));

const splittingTheShop: ChangeInFolder = (path) => {
  for (const [name, half] of Object.entries({ "one.txt": "left", "two.txt": "right" })) {
    mkdirSync(join(path, half));
    renameSync(join(path, "shop", name), join(path, half, name));
  }
};

async function sealChange(stream: StreamId, change: ChangeInFolder, step = 0): Promise<CommitId> {
  const { path } = await workspaces.reopen(project, stream);
  change(path);
  return workspaces.seal(project, stream, { ask: step + 1, step, attempt: 1, title: "Change the shop" });
}

async function enterTrunk(...changes: readonly ChangeInFolder[]): Promise<CommitId> {
  const commit = await sealChange(first, (path) => {
    for (const change of changes) change(path);
  });
  expect(await workspaces.integrate(project, first, commit)).toEqual({ kind: "merged", commit });
  return commit;
}

async function pathsUnmergedOnceReplanted(): Promise<string[] | undefined> {
  const { path } = await workspaces.replant(project, second);
  const checkout = await checkoutAt(project.repository, path);
  if (checkout === undefined) throw new Error(`The repository knows no workspace at ${path}.`);
  return markedRecord(checkout);
}

describe("the files that git names in a clash with the trunk", () => {
  it("come back as they are named, with a space at an end, an accent, a quote or a tab in them", async () => {
    const names = [' "of" the shop.txt', "a\ttab.txt", "ends in a space ", "the façade.txt"];
    const saying = (text: string) => writing(Object.fromEntries(names.map((name) => [name, text])));
    const refused = await sealChange(second, saying("8\n"));
    await enterTrunk(saying("12\n"));

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 4, paths: names },
    });
    expect(await pathsUnmergedOnceReplanted()).toEqual(names);
  });

  it("are the name that a file had and both that it was given, when each side renamed it otherwise", async () => {
    const refused = await sealChange(second, moving("model.txt", "novel.txt"));
    await enterTrunk(moving("model.txt", "atlas.txt"));

    const paths = ["atlas.txt", "model.txt", "novel.txt"];
    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 3, paths },
    });
    expect(await pathsUnmergedOnceReplanted()).toEqual(paths);
  });

  it("hold a file that a program makes, which a replanting takes from the trunk and leaves unmarked", async () => {
    const refused = await sealChange(second, writing({ [LOCK]: "lock: 3\n", "prices.txt": "8\n" }));
    await enterTrunk(writing({ [LOCK]: "lock: 2\n", "prices.txt": "12\n" }));

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 2, paths: [LOCK, "prices.txt"] },
    });
    expect(await pathsUnmergedOnceReplanted()).toEqual(["prices.txt"]);
  });

  it("are told by the attributes of the trunk, which say how a replanting merges each file", async () => {
    const refused = await sealChange(second, writing({ "model.txt": "a novel\n", "prices.txt": "8\n" }));
    const attributes = { ".gitattributes": "model.txt merge=union\n" };
    await enterTrunk(writing({ "model.txt": "an atlas\n", "prices.txt": "12\n", ...attributes }));

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 1, paths: ["prices.txt"] },
    });
    expect(await pathsUnmergedOnceReplanted()).toEqual(["prices.txt"]);
  });
});

describe("a clash in which git names no file, as when the trunk split a folder that the stream adds to", () => {
  it("is a conflict that says no path, as often as it is asked, and moves nothing", async () => {
    const refused = await sealChange(second, writing({ "shop/three.txt": "three\n" }));
    const trunk = await enterTrunk(splittingTheShop);

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({ kind: "conflict" });
    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({ kind: "conflict" });
    expect(await commitAt(project.repository, BRANCH)).toBe(refused);
    expect(await commitAt(project.repository, "refs/heads/main")).toBe(trunk);
  });

  it("names the files of the commit that clashed when that is so of the whole work alone", async () => {
    await sealChange(second, writing({ "shop/three.txt": "three\n", "prices.txt": "8\n" }));
    const refused = await sealChange(second, writing({ "prices.txt": "10\n" }), 1);
    await enterTrunk(splittingTheShop, writing({ "prices.txt": "12\n" }));

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 1, paths: ["prices.txt"] },
    });
  });
});

describe("a clash whose files git could not tell", () => {
  it("fails the order with what git said, and is not reported with the files of one commit alone", async () => {
    const refused = await sealChange(second, writing({ "prices.txt": "8\n" }));
    const trunk = await enterTrunk(writing({ "prices.txt": "12\n" }));
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *" merge-tree "*" ${trunk} ${refused}") echo "fatal: failure to merge" >&2; exit 128 ;; esac`,
    });

    await expect(workspaces.integrate(project, second, refused)).rejects.toThrow(
      new RegExp(
        `^The files that clash between the work at ${refused} and the trunk at ${trunk} could not be read\\. Git said: fatal: failure to merge$`,
      ),
    );
    unwatch();
    expect(await commitAt(project.repository, BRANCH)).toBe(refused);
    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 1, paths: ["prices.txt"] },
    });
  });
});
