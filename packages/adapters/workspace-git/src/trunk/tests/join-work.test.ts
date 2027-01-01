import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { gitOutput } from "../../shared/git.ts";
import { type Change, type ClashingWork, makeClashingWork } from "../../testing/clashing-work.ts";
import { fileAt } from "../../testing/index.ts";
import { joinWorkWithTrunk } from "../join-work.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = mkdtempSync(join(tmpdir(), "boros-join-work-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const LIST = "a\nb\nc\nd\ne\nf\ng\nh\n";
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

describe("a place where the trunk and the stream touch", () => {
  it("is where the trunk and the stream each added lines at one point", async () => {
    const sides = await clashOf(
      { "list.txt": LIST },
      { "list.txt": "a\nb\nt1\nt2\nc\nd\ne\nf\ng\nh\n" },
      { "list.txt": "a\nb\ns\nc\nd\ne\nf\ng\nh\n" },
    );

    const joined = await joinOf(sides);
    expect(joined).toEqual({
      kind: "joined",
      head: expect.any(String),
      files: ["list.txt"],
      places: [
        { path: "list.txt", line: 3, base: "", trunk: "t1\nt2\n", stream: "s\n", result: "t1\nt2\ns\n" },
      ],
    });
    expect(await fileAt(sides.repository, joined.head, "list.txt")).toBe("a\nb\nt1\nt2\ns\nc\nd\ne\nf\ng\nh");
  });

  it("is told by its line in the result for each of several places, in two files, beside what git put together", async () => {
    const sides = await clashOf(
      { "list.txt": LIST, "shop/more names.txt": "x\ny\nz\n", "alone.txt": "1\n2\n3\n4\n5\n" },
      {
        "list.txt": "T0\na\nb\nB1\nc\nd\nE\nf\ng\nh\nsame\n",
        "shop/more names.txt": "X\ny\nz\n",
        "alone.txt": "one\n2\n3\n4\n5\n",
      },
      {
        "list.txt": "a\nb\ns1\ns2\nc\nd\ne\nF\ng\nh\nsame\n",
        "shop/more names.txt": "x\nY\nz\n",
        "alone.txt": "1\n2\n3\n4\nfive\n",
      },
    );

    const { head, files, places } = await joinOf(sides);
    expect(files).toEqual(["list.txt", "shop/more names.txt"]);
    expect(places).toEqual([
      { path: "list.txt", line: 4, base: "", trunk: "B1\n", stream: "s1\ns2\n", result: "B1\ns1\ns2\n" },
      { path: "list.txt", line: 9, base: "e\nf\n", trunk: "E\nf\n", stream: "e\nF\n", result: "E\nF\n" },
      {
        path: "shop/more names.txt",
        line: 1,
        base: "x\ny\n",
        trunk: "X\ny\n",
        stream: "x\nY\n",
        result: "X\nY\n",
      },
    ]);
    expect(await fileAt(sides.repository, head, "list.txt")).toBe(
      "T0\na\nb\nB1\ns1\ns2\nc\nd\nE\nF\ng\nh\nsame",
    );
    expect(await fileAt(sides.repository, head, "shop/more names.txt")).toBe("X\nY\nz");
    expect(await fileAt(sides.repository, head, "alone.txt")).toBe("one\n2\n3\n4\nfive");
  });

  it("reaches over every change that touches the one before it, also one that lies inside another", async () => {
    const sides = await clashOf(
      { "list.txt": LIST },
      { "list.txt": "a\nB\nc\nt\nd\nE\nf\ng\nh\n" },
      { "list.txt": "a\nb\nC\nD\ne\nf\ns\ng\nh\n" },
    );

    const { head, places } = await joinOf(sides);
    expect(places).toEqual([
      {
        path: "list.txt",
        line: 2,
        base: "b\nc\nd\ne\n",
        trunk: "B\nc\nt\nd\nE\n",
        stream: "b\nC\nD\ne\n",
        result: "B\nC\nD\nt\nE\n",
      },
    ]);
    expect(await fileAt(sides.repository, head, "list.txt")).toBe("a\nB\nC\nD\nt\nE\nf\ns\ng\nh");
  });

  it("is found among lines that repeat, where another way to compare them finds other places", async () => {
    const one = await clashOf(
      { "list.txt": "b\n\n" },
      { "list.txt": "b\nb\n\n}\n" },
      { "list.txt": "b\nb\n\n  c\n  }\n" },
    );
    expect((await joinOf(one)).places).toEqual([
      {
        path: "list.txt",
        line: 4,
        base: "",
        trunk: "}\n",
        stream: "  c\n  }\n",
        result: "}\n  c\n  }\n",
      },
    ]);

    const other = await clashOf(
      { "list.txt": "  c\nb\n    d\n" },
      { "list.txt": "  c\nb\na\nb\n    d\n    d\n\n" },
      { "list.txt": "  c\nb\n    d\n  c\n\n" },
    );
    expect((await joinOf(other)).places).toEqual([
      {
        path: "list.txt",
        line: 6,
        base: "",
        trunk: "    d\n\n",
        stream: "  c\n\n",
        result: "    d\n\n  c\n\n",
      },
    ]);
  });

  it("is joined in a file whose last line has no end, and keeps it so", async () => {
    const sides = await clashOf({ "list.txt": "a\nb" }, { "list.txt": "t\na\nb" }, { "list.txt": "S\nb" });

    const { head, places } = await joinOf(sides);
    expect(places).toEqual([
      { path: "list.txt", line: 1, base: "a\n", trunk: "t\na\n", stream: "S\n", result: "t\nS\n" },
    ]);
    expect(await gitOutput(sides.repository, ["cat-file", "-s", `${head}:list.txt`])).toBe("5");
  });

  it("is joined when the line without an end is in the place itself", async () => {
    const sides = await clashOf({ "list.txt": "a\n" }, { "list.txt": "a\nt\n" }, { "list.txt": "a\ns" });

    const { head, places } = await joinOf(sides);
    expect(places).toEqual([
      { path: "list.txt", line: 2, base: "", trunk: "t\n", stream: "s", result: "t\ns" },
    ]);
    expect(await gitOutput(sides.repository, ["cat-file", "-s", `${head}:list.txt`])).toBe("5");
  });

  it("is the whole of a file that was empty", async () => {
    const sides = await clashOf({ "list.txt": "" }, { "list.txt": "t\n" }, { "list.txt": "s\n" });

    expect((await joinOf(sides)).places).toEqual([
      { path: "list.txt", line: 1, base: "", trunk: "t\n", stream: "s\n", result: "t\ns\n" },
    ]);
  });

  it("is never taken from marks or headers that a file holds as its own text", async () => {
    const guide = "<<<<<<< ours\nt\n||||||| base\n=======\ns\n>>>>>>> theirs\n@@ -2 +5 @@\nend\n";
    const added = "<<<<<<< ours\n=======\n>>>>>>> theirs\n@@ -2 +5 @@\n";
    const sides = await clashOf(
      { "guide.txt": guide },
      { "guide.txt": `${guide}T\n${added}` },
      { "guide.txt": `${guide}${added}S\n` },
    );

    const { head, places } = await joinOf(sides);
    expect(places).toEqual([
      {
        path: "guide.txt",
        line: 9,
        base: "",
        trunk: `T\n${added}`,
        stream: `${added}S\n`,
        result: `T\n${added}${added}S\n`,
      },
    ]);
    expect(await fileAt(sides.repository, head, "guide.txt")).toBe(`${guide}T\n${added}${added}S`);
  });

  it("is told with every letter as the file has it", async () => {
    const sides = await clashOf(
      { "façade.txt": "\uFEFFa\r\n" },
      { "façade.txt": "\uFEFFa\r\né\r\n" },
      { "façade.txt": "\uFEFFa\r\n漢\r\n" },
    );

    const { files, places } = await joinOf(sides);
    expect(files).toEqual(["façade.txt"]);
    expect(places).toEqual([
      { path: "façade.txt", line: 2, base: "", trunk: "é\r\n", stream: "漢\r\n", result: "é\r\n漢\r\n" },
    ]);
  });

  it("keeps the mode of a program", async () => {
    const program = (text: string) => (path: string) =>
      writeFileSync(join(path, "run.sh"), text, { mode: 0o755 });
    const sides = await clashOf(program("a\n"), program("a\nt\n"), program("a\ns\n"));

    const { head } = await joinOf(sides);
    expect(await gitOutput(sides.repository, ["ls-tree", "--format=%(objectmode)", head, "run.sh"])).toBe(
      "100755",
    );
  });
});

describe("the attributes by which work is joined", () => {
  it("are those of the stream, as in a rebase", async () => {
    const files = { "list.txt": "a\n", "notes.txt": "n\n" };
    const onTrunk = { "list.txt": "a\nt\n", "notes.txt": "T\n" };
    const ofStream = { "list.txt": "a\ns\n", "notes.txt": "S\n" };
    const attributes = { ".gitattributes": "notes.txt merge=union\n" };

    const byStream = await clashOf(files, onTrunk, { ...ofStream, ...attributes });
    const { head, files: joined } = await joinOf(byStream);
    expect(joined).toEqual(["list.txt"]);
    expect(await fileAt(byStream.repository, head, "notes.txt")).toBe("T\nS");

    const byTrunk = await clashOf(files, { ...onTrunk, ...attributes }, ofStream);
    expect(await joinWorkWithTrunk(byTrunk.checkout, [], byTrunk)).toEqual(NOTHING);
  });

  it("may give the marks of git another length, or say how a file is shown, and change nothing", async () => {
    const attributes = { ".gitattributes": "* conflict-marker-size=20 -diff\n" };
    const sides = await clashOf(
      { "list.txt": "a\n", ...attributes },
      { "list.txt": "a\nt\n" },
      { "list.txt": "a\ns\n" },
    );

    expect((await joinOf(sides)).places).toEqual([
      { path: "list.txt", line: 2, base: "", trunk: "t\n", stream: "s\n", result: "t\ns\n" },
    ]);
  });

  it("change no end of a line that the file had before the attributes said another", async () => {
    const sides = await clashOf(
      { "list.txt": "a\r\n" },
      { "list.txt": "a\r\nt\r\n" },
      (path) => {
        const longAgo = new Date("2026-01-01T00:00:00Z");
        writeFileSync(join(path, "list.txt"), "a\r\ns\r\n");
        utimesSync(join(path, "list.txt"), longAgo, longAgo);
      },
      { ".gitattributes": "* text\n" },
    );

    const { head } = await joinOf(sides);
    expect(await gitOutput(sides.repository, ["cat-file", "-s", `${head}:list.txt`])).toBe("9");
  });
});
