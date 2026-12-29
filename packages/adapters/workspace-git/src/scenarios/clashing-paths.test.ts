import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { type CommitId, type StreamId, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkoutAt } from "../candidate/checkout.ts";
import { GitWorkspaces } from "../git-workspaces.ts";
import { markedRecord } from "../reading/marks.ts";
import { commitAt, createRepository, watchingGit } from "../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-clashing-paths-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const first = StreamIdSchema.parse("stream-1");
const second = StreamIdSchema.parse("stream-2");
const BRANCH = `refs/heads/boros/${second}`;
const LOCK = "pnpm-lock.yaml";
const TEMPORARY_VARIABLE = "TMPDIR";
const temporaryOfTheMachine = process.env[TEMPORARY_VARIABLE];
const STARTING_FILES = {
  "prices.txt": "10\n",
  "model.txt": "a book\n",
  [LOCK]: "lock: 1\n",
  "shop/one.txt": "one\n",
  "shop/two.txt": "two\n",
  " back room/notes.txt": "a note\n",
  "-front/notes.txt": "a note\n",
};

type ChangeInFolder = (folder: string) => void;

let cases = 0;
let folder: string;
let project: ProjectConfig;
let workspaces: GitWorkspaces;
let temporary: string;
let unwatch = () => {};
afterEach(() => {
  unwatch();
  unwatch = () => {};
  if (temporaryOfTheMachine === undefined) delete process.env[TEMPORARY_VARIABLE];
  else process.env[TEMPORARY_VARIABLE] = temporaryOfTheMachine;
});

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, STARTING_FILES);
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository, generated: [LOCK] });
  workspaces = new GitWorkspaces(join(folder, "workspaces"));
  temporary = join(folder, "temporary");
  mkdirSync(temporary);
  process.env[TEMPORARY_VARIABLE] = temporary;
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

describe("the attributes of the trunk, by which the files of a clash are told", () => {
  const NOTES = [" back room/notes.txt", "-front/notes.txt"];
  const ONLY_PRICES = { kind: "conflict", clashing: { count: 1, paths: ["prices.txt"] } };

  const writingEverywhere = (text: string, price: string) =>
    writing({ ...Object.fromEntries(NOTES.map((name) => [name, text])), "prices.txt": price });

  async function clashWithAttributesInFolders() {
    const refused = await sealChange(second, writingEverywhere("a novel\n", "8\n"));
    const union = "notes.txt merge=union\n";
    const attributes = { " back room/.gitattributes": union, "-front/.gitattributes": union };
    const trunk = await enterTrunk(writingEverywhere("an atlas\n", "12\n"), writing(attributes));
    return { refused, trunk };
  }

  it("are those of each of its folders, whatever the name of the folder starts with", async () => {
    const { refused } = await clashWithAttributesInFolders();

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual(ONLY_PRICES);
    expect(await pathsUnmergedOnceReplanted()).toEqual(["prices.txt"]);
  });

  it("are not those that the stream alone wrote, which a replanting does not merge by", async () => {
    const attributes = { ".gitattributes": "model.txt merge=union\n" };
    const novel = writing({ "model.txt": "a novel\n", "prices.txt": "8\n", ...attributes });
    const refused = await sealChange(second, novel);
    await enterTrunk(writing({ "model.txt": "an atlas\n", "prices.txt": "12\n" }));

    const paths = ["model.txt", "prices.txt"];
    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 2, paths },
    });
    expect(await pathsUnmergedOnceReplanted()).toEqual(paths);
  });

  it("are written alone in a folder made for them, in the temporary folder of the machine, which is then gone", async () => {
    const { refused, trunk } = await clashWithAttributesInFolders();
    const seen = join(folder, "seen.txt");
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$*" in *" merge-tree "*" ${trunk} ${refused}") { echo "$GIT_WORK_TREE"; find . -type f | sort; } > '${seen}' ;; esac`,
    });

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual(ONLY_PRICES);
    const [read = "", ...files] = readFileSync(seen, "utf8").trimEnd().split("\n");
    expect(read.replace(temporary, "TEMPORARY")).toMatch(
      new RegExp(`^TEMPORARY/boros-attributes-[A-Za-z0-9]{6}/${trunk}$`),
    );
    expect(files).toEqual(["./ back room/.gitattributes", "./-front/.gitattributes"]);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("are the same by a git whose merge crashes when it is told where to read the attributes", async () => {
    const { refused } = await clashWithAttributesInFolders();
    unwatch = watchingGit(join(folder, "watching"), {
      before: `case "$GIT_ATTR_SOURCE $*" in " "*) ;; *" merge-tree "*) echo "Segmentation fault" >&2; exit 139 ;; esac`,
    });

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual(ONLY_PRICES);
  });

  it("are the same by a git that does not know it may be told where to read the attributes", async () => {
    const { refused } = await clashWithAttributesInFolders();
    unwatch = watchingGit(join(folder, "watching"), { before: "unset GIT_ATTR_SOURCE" });

    expect(await workspaces.integrate(project, second, refused)).toStrictEqual(ONLY_PRICES);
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
    expect(readdirSync(temporary)).toEqual([]);
    expect(await commitAt(project.repository, BRANCH)).toBe(refused);
    expect(await workspaces.integrate(project, second, refused)).toStrictEqual({
      kind: "conflict",
      clashing: { count: 1, paths: ["prices.txt"] },
    });
  });
});
