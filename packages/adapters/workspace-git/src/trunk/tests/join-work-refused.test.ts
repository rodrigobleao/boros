import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import {
  type Change,
  type ClashingWork,
  changeFolder,
  makeClashingWork,
} from "../../testing/clashing-work.ts";
import { joinWorkWithTrunk } from "../join-work.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-join-work-refused-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LIST = "a\nb\nc\nd\ne\nf\ng\nh\n";
const LOCK = "pnpm-lock.yaml";
const NOTHING = { kind: "nothing_joined" };

let cases = 0;

function clashOf(start: Change, onTrunk: Change, ...ofStream: readonly Change[]): Promise<ClashingWork> {
  return makeClashingWork(join(root, `case-${++cases}`), start, onTrunk, ...ofStream);
}

async function joinOf(sides: ClashingWork, generated: readonly string[] = []) {
  const joined = await joinWorkWithTrunk(sides.checkout, generated, sides);
  if (joined.kind !== "joined") throw new Error("Nothing was joined.");
  return joined;
}

describe("a clash of which nothing is joined, though one of its files could be", () => {
  const start = { "good.txt": "a\n", "other.txt": LIST };
  const trunkGood = { "good.txt": "a\nt\n" };
  const streamGood = { "good.txt": "a\ns\n" };
  const T = LIST.replace("c\n", "c\nt\n");
  const S = LIST.replace("c\n", "c\ns\n");
  const both =
    (good: Change, more: Change): Change =>
    async (path) => {
      await changeFolder(path, good);
      await changeFolder(path, more);
    };
  const moving =
    (text: string): Change =>
    (path) => {
      renameSync(join(path, "other.txt"), join(path, "moved.txt"));
      writeFileSync(join(path, "moved.txt"), text);
    };
  const asProgram =
    (text: string): Change =>
    (path) => {
      writeFileSync(join(path, "other.txt"), text);
      chmodSync(join(path, "other.txt"), 0o755);
    };
  const linking =
    (to: string): Change =>
    (path) => {
      unlinkSync(join(path, "other.txt"));
      symlinkSync(to, join(path, "other.txt"));
    };
  const holding =
    (digit: string): Change =>
    async (path) => {
      mkdirSync(join(path, "inner"), { recursive: true });
      const entry = `160000,${digit.repeat(40)},inner`;
      await gitOutput(path, ["update-index", "--add", "--cacheinfo", entry]);
    };
  const withLetterOutOfUtf8 = (text: string) => Buffer.from(text.replace("h\n", "\xe9\n"), "latin1");
  const late = "x".repeat(9_000);

  it.each<[string, Change, Change, Change]>([
    ["has a line that both sides changed", {}, { "other.txt": "A\n" }, { "other.txt": "B\n" }],
    [
      "has a place that can be joined and one that cannot",
      {},
      { "other.txt": T.replace("h\n", "T\n") },
      { "other.txt": S.replace("h\n", "S\n") },
    ],
    ["was deleted by the trunk", {}, { "other.txt": undefined }, { "other.txt": S }],
    ["was deleted by the stream", {}, { "other.txt": T }, { "other.txt": undefined }],
    ["was created by both sides", {}, { "new.txt": "t\n" }, { "new.txt": "s\n" }],
    ["had its mode changed by the trunk", {}, asProgram(T), { "other.txt": S }],
    ["had its mode changed by the stream", {}, { "other.txt": T }, asProgram(S)],
    [
      "holds a byte that no text holds, further on than git looks",
      { "other.txt": `${late}\n\0\nb\n` },
      { "other.txt": `${late}\n\0\nb\nt\n` },
      { "other.txt": `${late}\n\0\nb\ns\n` },
    ],
    [
      "held letters that are not of UTF-8 before both sides mended them",
      { "other.txt": withLetterOutOfUtf8(LIST) },
      { "other.txt": T },
      { "other.txt": S },
    ],
    [
      "holds letters that are not of UTF-8 on the trunk",
      {},
      { "other.txt": withLetterOutOfUtf8(T) },
      { "other.txt": S },
    ],
    [
      "holds letters that are not of UTF-8 in the stream",
      {},
      { "other.txt": T },
      { "other.txt": withLetterOutOfUtf8(S) },
    ],
    [
      "holds a byte that no text holds",
      { "other.txt": "\0\n" },
      { "other.txt": "\0\nt\n" },
      { "other.txt": "\0\ns\n" },
    ],
    ["became a link on the trunk", {}, linking("trunk"), { "other.txt": S }],
    ["became a link in the stream", {}, { "other.txt": T }, linking("stream")],
    ["is another repository", holding("1"), holding("2"), holding("3")],
  ])("is one where the other file %s", async (_, more, trunk, stream) => {
    const sides = await clashOf(both(start, more), both(trunkGood, trunk), both(streamGood, stream));

    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(NOTHING);
  });

  it("is one where a side moved the other file, whichever side it was", async () => {
    const byTrunk = await clashOf(start, both(trunkGood, moving(T)), both(streamGood, { "other.txt": S }));
    expect(await joinWorkWithTrunk(byTrunk.checkout, [], byTrunk)).toEqual(NOTHING);

    const byStream = await clashOf(start, both(trunkGood, { "other.txt": T }), both(streamGood, moving(S)));
    expect(await joinWorkWithTrunk(byStream.checkout, [], byStream)).toEqual(NOTHING);
  });

  it("is one where the other file is a link that each side pointed elsewhere", async () => {
    const sides = await clashOf(
      both(start, linking("a\n")),
      both(trunkGood, linking("a\nt\n")),
      both(streamGood, linking("a\ns\n")),
    );

    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(NOTHING);
  });

  it("is one where the attributes give the marks of git in the other file fewer letters", async () => {
    const sides = await clashOf(
      { ...start, ".gitattributes": "other.txt conflict-marker-size=3\n" },
      both(trunkGood, { "other.txt": T }),
      both(streamGood, { "other.txt": S }),
    );

    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(NOTHING);
  });

  it("is one where the attributes of the stream say that the other file is no text", async () => {
    const sides = await clashOf(
      { ...start, ".gitattributes": "other.txt -merge\n" },
      both(trunkGood, { "other.txt": T }),
      both(streamGood, { "other.txt": S }),
    );

    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(NOTHING);
  });

  it("is one where the project names the other file in `generated`", async () => {
    const files = { "good.txt": "a\n", [LOCK]: LIST };
    const sides = await clashOf(files, { ...trunkGood, [LOCK]: T }, { ...streamGood, [LOCK]: S });

    expect(await joinWorkWithTrunk(sides.checkout, ["none.txt", LOCK], sides)).toEqual(NOTHING);
    expect((await joinOf(sides, ["none.txt"])).files).toEqual(["good.txt", LOCK]);
  });

  it("is one where the trunk split a folder that the stream adds to, for which git names no file", async () => {
    const shop = { "shop/one.txt": "one\n", "shop/two.txt": "two\n" };
    const split = {
      "shop/one.txt": undefined,
      "shop/two.txt": undefined,
      "left/one.txt": "one\n",
      "right/two.txt": "two\n",
    };
    const sides = await clashOf(
      { ...start, ...shop },
      { ...trunkGood, ...split },
      { ...streamGood, "shop/three.txt": "three\n" },
    );

    expect(await joinWorkWithTrunk(sides.checkout, [], sides)).toEqual(NOTHING);
  });
});
