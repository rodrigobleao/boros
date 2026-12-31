import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorkspaces } from "../../git-workspaces.ts";
import { gitOutput, gitOutputWithFilesAllowed } from "../../shared/git.ts";
import {
  commitAt,
  commitLikeARun,
  createRepository,
  messageAt,
  subjectsOf,
  watchingGit,
} from "../../testing/index.ts";
import { NOTHING_LEFT, streamsLeftIn } from "../../testing/left-of-streams.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-put-work-on-trunk-cut-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const stream = StreamIdSchema.parse("stream-1");
const BRANCH = `refs/heads/boros/${stream}`;
const TRUNK = "refs/heads/main";
const MOVE = `refs/boros/put-on-trunk/boros/${stream}`;
const MARKED = /^<<<<<<< [^\n]*\n12\n=======\n8\n>>>>>>> [^\n]*\n$/;

const WHOLE_ON_TRUNK = {
  loose: ["M README.md", "?? notes.txt"],
  "README.md": "Half described.\n",
  "notes.txt": "left by a run\n",
  "model.txt": "a book\n",
  "maps.txt": "a map\n",
  "prices.txt": expect.stringMatching(MARKED),
  marked: ["prices.txt", "prices.txt"],
  steps: ["Do the step 2", "Do the step 1"],
};
const WHOLE_AS_IT_WAS = { ...WHOLE_ON_TRUNK, "maps.txt": undefined, "prices.txt": "8\n", marked: [] };

let cases = 0;
let folder: string;
let project: ProjectConfig;
let trunk: string;
let path: string;
let unwatch = () => {};
afterEach(() => unwatch());

function nextBoros(): GitWorkspaces {
  return new GitWorkspaces(join(folder, "workspaces"));
}

function labelOf(ask: number) {
  return { ask, step: ask - 1, attempt: 1, title: `Do the step ${ask}` };
}

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  const repository = await createRepository(folder, { "README.md": "A shop.\n", "prices.txt": "10\n" });
  project = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
  const boros = nextBoros();
  path = (await boros.prepare(project, stream)).path;
  writeFileSync(join(path, "model.txt"), "a book\n");
  await boros.seal(project, stream, labelOf(1));
  writeFileSync(join(path, "prices.txt"), "8\n");
  await boros.seal(project, stream, labelOf(2));
  writeFileSync(join(path, "README.md"), "Half described.\n");
  writeFileSync(join(path, "notes.txt"), "left by a run\n");
  await boros.candidate(project, stream, EffectIdSchema.parse("round-1"));
  const seed = join(folder, "seed");
  writeFileSync(join(seed, "prices.txt"), "12\n");
  writeFileSync(join(seed, "maps.txt"), "a map\n");
  await commitLikeARun(seed, "Move the trunk");
  await gitOutputWithFilesAllowed(repository, ["fetch", "--quiet", seed, `main:${TRUNK}`]);
  trunk = await commitAt(repository, TRUNK);
});

async function dieAt(asked: string, moment = "true"): Promise<void> {
  const dead = join(folder, "dead");
  rmSync(dead, { force: true });
  unwatch = watchingGit(join(folder, "watching"), {
    before: `[ ! -e '${dead}' ] || exit 128; if ${moment}; then case "$*" in ${asked}) touch '${dead}'; exit 128 ;; esac; fi`,
  });
  await expect(nextBoros().putOnTrunk(project, stream)).rejects.toThrow();
  unwatch();
  expect(existsSync(dead)).toBe(true);
}

function readIfThere(name: string): string | undefined {
  return existsSync(join(path, name)) ? readFileSync(join(path, name), "utf8") : undefined;
}

async function readWorkOfStream() {
  const listed = await gitOutput(path, ["status", "--porcelain", "--untracked-files=all"]);
  const names = ["README.md", "notes.txt", "model.txt", "maps.txt", "prices.txt"];
  return {
    ...Object.fromEntries(names.map((name) => [name, readIfThere(name)])),
    loose: listed.split("\n").map((line) => line.trim()),
    marked: (await nextBoros().marksLeft(project, stream)).map((mark) => mark.path),
    steps: await subjectsOf(project.repository, `${TRUNK}..${BRANCH}`),
  };
}

function listNamesOfMove(): Promise<string> {
  return gitOutput(project.repository, ["for-each-ref", MOVE, "refs/boros/candidate"]);
}

const BEFORE_IT_IS_NAMED = [
  ["the loose work is committed", '*"commit-tree "*"The loose work of "*'],
  ["the first step is made again", '*"merge-tree "*'],
  ["the move is named", `*"update-ref ${MOVE} "*`],
] as const;

const ONCE_IT_IS_NAMED = [
  ["the branch moves", `*"update-ref ${BRANCH} "*`],
  ["the folder is put on the branch", '*"symbolic-ref HEAD "*'],
  ["the index names the loose work", '*"read-tree --reset "*'],
  ["the files are written", '*"read-tree --reset -u "*'],
  ["the work is loose again", '*" reset"'],
  ["the marks are recorded", '*"rev-parse --git-path boros-marked.json"'],
  ["the older candidate is forgotten", '*"update-ref -d refs/boros/candidate/"*'],
  ["the name of the move is forgotten", '*"update-ref -d refs/boros/put-on-trunk/"*'],
] as const;

describe("a boros that dies while it puts all the work of a stream on top of the trunk", () => {
  it.each(BEFORE_IT_IS_NAMED)(
    "moved nothing right before %s, and the next one does it all",
    async (_, asked) => {
      await dieAt(asked);
      await nextBoros().reopen(project, stream);
      expect(await readWorkOfStream()).toEqual(WHOLE_AS_IT_WAS);

      await nextBoros().putOnTrunk(project, stream);
      expect(await readWorkOfStream()).toEqual(WHOLE_ON_TRUNK);
      expect(await listNamesOfMove()).toBe("");
    },
  );

  it.each(ONCE_IT_IS_NAMED)(
    "right before %s has the next one end the move when it opens the folder",
    async (_, asked) => {
      await dieAt(asked, `[ -e '${join(project.repository, MOVE)}' ]`);
      await nextBoros().reopen(project, stream);
      expect(await readWorkOfStream()).toEqual(WHOLE_ON_TRUNK);
      expect(await commitAt(project.repository, `${BRANCH}~2`)).toBe(trunk);
      expect(await listNamesOfMove()).toBe("");

      const head = await commitAt(project.repository, BRANCH);
      await nextBoros().putOnTrunk(project, stream);
      expect(await readWorkOfStream()).toEqual(WHOLE_ON_TRUNK);
      expect(await commitAt(project.repository, BRANCH)).toBe(head);
    },
  );
});

describe("a branch that someone moved after a boros died with the move of its work named", () => {
  it("is left where it was put, and the order fails with the move still named", async () => {
    await dieAt(`*"update-ref ${BRANCH} "*`);
    const elsewhere = await commitAt(project.repository, `${BRANCH}~1`);
    await gitOutput(project.repository, ["update-ref", BRANCH, elsewhere]);

    await expect(nextBoros().reopen(project, stream)).rejects.toThrow(`update-ref ${BRANCH} `);
    expect(await commitAt(project.repository, BRANCH)).toBe(elsewhere);
    expect(await listNamesOfMove()).toContain(MOVE);
    expect(readIfThere("README.md")).toBe("Half described.\n");
    expect(readIfThere("notes.txt")).toBe("left by a run\n");
  });
});

async function dieWithFilesHalfWritten(): Promise<void> {
  const dead = join(folder, "dead");
  const tear = `rm -f '${path}/model.txt' '${path}/notes.txt'; echo half > '${path}/maps.txt'; touch '${dead}'; exit 128`;
  unwatch = watchingGit(join(folder, "watching"), {
    before: `[ ! -e '${dead}' ] || exit 128`,
    after: `case "$*" in *"read-tree --reset -u "*) ${tear} ;; esac`,
  });
  await expect(nextBoros().putOnTrunk(project, stream)).rejects.toThrow();
  unwatch();
  expect(readIfThere("maps.txt")).toBe("half\n");
}

describe("work that was left half moved onto the trunk, with its files half written", () => {
  beforeEach(dieWithFilesHalfWritten);

  it.each(["reopen", "locate", "marksLeft", "putOnTrunk"] as const)("is whole after %s", async (order) => {
    await nextBoros()[order](project, stream);
    expect(await readWorkOfStream()).toEqual(WHOLE_ON_TRUNK);
  });

  it("is moved once by a boros that is asked for the folder twice at the same time", async () => {
    const boros = nextBoros();
    await Promise.all([boros.locate(project, stream), boros.locate(project, stream)]);
    expect(await readWorkOfStream()).toEqual(WHOLE_ON_TRUNK);
  });

  it("is whole when its folder was lost meanwhile", async () => {
    rmSync(path, { recursive: true });
    await nextBoros().reopen(project, stream);
    expect(await readWorkOfStream()).toEqual(WHOLE_ON_TRUNK);
  });

  it("is whole when it was shelved meanwhile", async () => {
    await nextBoros().shelve(project, stream);
    expect(existsSync(path)).toBe(false);
    await nextBoros().locate(project, stream);
    expect(await readWorkOfStream()).toEqual(WHOLE_ON_TRUNK);
  });

  it("is moved whole before a clean start, which leaves every sealed step, and its loose work does not come back", async () => {
    const committed = { ...WHOLE_ON_TRUNK, "README.md": "A shop.\n", "notes.txt": undefined, loose: [""] };
    await nextBoros().prepare(project, stream);
    expect(await readWorkOfStream()).toEqual(committed);
    await nextBoros().reopen(project, stream);
    expect(await readWorkOfStream()).toEqual(committed);
  });

  it("is compared with the trunk by what the stream changed, and nothing is moved for that", async () => {
    const compared = await nextBoros().compareWithTrunk(project, stream, []);
    expect(compared).toMatchObject({
      from: trunk,
      pathsOfStream: ["README.md", "model.txt", "notes.txt", "prices.txt"],
    });
    expect(readIfThere("maps.txt")).toBe("half\n");
    expect(await listNamesOfMove()).toContain(MOVE);
    const said = `The work of boros/${stream} on top of ${trunk}\n\nBoros-Marked: ["prices.txt"]`;
    expect(await messageAt(project.repository, MOVE)).toBe(said);
    expect(await messageAt(project.repository, `${MOVE}^2`)).toBe(`The loose work of boros/${stream}`);
  });

  it("leaves no name when the stream is discarded", async () => {
    await nextBoros().discard(project, stream);
    expect(await streamsLeftIn(join(folder, "workspaces"), project.repository)).toEqual(NOTHING_LEFT);
  });
});
