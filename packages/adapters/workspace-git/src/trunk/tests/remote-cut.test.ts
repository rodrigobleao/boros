import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForgeGaveNoAnswer } from "@boros/application";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import { expectOrderFailsWhenCut, whileGitFailsAt } from "../../testing/cut-git.ts";
import { commitAt, createRemote, createRepository, pushedElsewhere } from "../../testing/index.ts";
import { letRealGitAnswer, playGitAsked } from "../../testing/played-git.ts";
import { followRemote, type Remote } from "../remote.ts";

vi.mock("node:child_process", async (actual) => ({
  ...(await actual<object>()),
  execFile: (await import("../../testing/played-git.ts")).execFile,
}));

const root = mkdtempSync(join(tmpdir(), "boros-remote-cut-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const AT_ONCE = { pausesMs: [], pause: async () => {} };
const TRUNK = "refs/heads/main";

let cases = 0;
let folder: string;
let repository: string;
let remote: Remote;
let start: string;

beforeEach(async () => {
  folder = join(root, `case-${++cases}`);
  repository = await createRepository(folder, { "README.md": "A shop.\n" });
  remote = { url: await createRemote(folder, repository), branch: "main", credentials: undefined };
  start = await commitAt(repository, TRUNK);
});

const follow = () => followRemote(repository, "main", remote, AT_ONCE);
const expectCutAt = (words: string) =>
  expectOrderFailsWhenCut(repository, { words, folder: repository }, follow);

describe("the trunk of boros that follows a remote, when the limit of git cuts one answer", () => {
  it("is not taken for missing, and keeps the work that the remote does not hold", async () => {
    await follow();
    const ours = await gitOutput(repository, ["commit-tree", `${start}^{tree}`, "-p", start, "-m", "Ours"]);
    await gitOutput(repository, ["update-ref", TRUNK, ours]);

    await expectCutAt(`rev-parse ${TRUNK}`);
    expect(await commitAt(repository, TRUNK)).toBe(ours);
    expect(await commitAt(remote.url, TRUNK)).toBe(start);
    await whileGitFailsAt(`rev-parse ${TRUNK}`, follow);
    expect(await commitAt(repository, TRUNK)).toBe(start);
  });

  it("does not hide that the owner moved the remote back, and sends nothing there", async () => {
    const theirs = await pushedElsewhere(folder, remote.url, "notes.txt", "from the owner");
    await follow();
    await gitOutput(remote.url, ["update-ref", TRUNK, start]);
    const words = `merge-base --is-ancestor ${start} ${theirs}`;

    await expectCutAt(words);
    expect(await commitAt(repository, TRUNK)).toBe(theirs);
    expect(await commitAt(remote.url, TRUNK)).toBe(start);
    await follow();
    expect(await commitAt(repository, TRUNK)).toBe(start);
    expect(await commitAt(remote.url, TRUNK)).toBe(start);
  });
});

describe("a git that reaches the remote, when its time ends", () => {
  it("is told as a remote that gave no answer, for the read and for the sending", async () => {
    await follow();
    const ours = await gitOutput(repository, ["commit-tree", `${start}^{tree}`, "-p", start, "-m", "Ours"]);
    await gitOutput(repository, ["update-ref", TRUNK, ours]);
    const said = "Git said: git was cut by its limit of 600000 ms";
    const calls = {
      [`fetch --no-tags -- ${remote.url} ${TRUNK}`]: `The branch main of the remote could not be read. ${said}`,
      [`push -- ${remote.url} ${ours}:${TRUNK}`]: `The remote did not take the trunk main of boros. ${said}`,
    };
    try {
      for (const [words, message] of Object.entries(calls)) {
        playGitAsked(words, "cut");
        await expect(follow()).rejects.toThrow(new ForgeGaveNoAnswer(message));
        await expect(follow()).rejects.toThrow(ForgeGaveNoAnswer);
      }
    } finally {
      letRealGitAnswer();
    }
  });
});
