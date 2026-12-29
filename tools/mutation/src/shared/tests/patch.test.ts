import { patchWithLines, plainLineText } from "@boros/kernel/testing";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { changedLines, readPatch } from "../patch.ts";

/** What a patch changes, as plain values: each file with its lines in rising order. */
function read(patch: string): Record<string, number[]> {
  const found = [...changedLines(patch)].map(([file, lines]) => [file, [...lines].sort((a, b) => a - b)]);
  return Object.fromEntries(found);
}

const ONE_FILE = `diff --git a/src/price.ts b/src/price.ts
index 1111111..2222222 100644
--- a/src/price.ts
+++ b/src/price.ts
@@ -1,5 +1,6 @@
 export function total(prices: number[]): number {
-  return prices.length;
+  const sum = prices.reduce((all, price) => all + price, 0);
+  return sum;
 }
 
 export const NAME = "price";
@@ -20,3 +21,4 @@ export function last(): number {
   return 1;
 }
 // the end
+export const MORE = true;
`;

describe("the lines that a patch changes", () => {
  it("are the ones it adds or rewrites, by the number they have after the change", () => {
    expect(read(ONE_FILE)).toEqual({ "src/price.ts": [2, 3, 24] });
  });

  it("are told apart by file, and a file that the change removes has none", () => {
    const patch = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -3 +3 @@
-old
+new
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
diff --git a/b.ts b/b.ts
new file mode 100644
--- /dev/null
+++ b/b.ts
@@ -0,0 +1,2 @@
+first
+second
`;
    expect(read(patch)).toEqual({ "a.ts": [3], "b.ts": [1, 2] });
  });

  it("count a group as its first line says, so a line of code that looks like a line of the patch is code", () => {
    const patch = `diff --git a/counter.ts b/counter.ts
--- a/counter.ts
+++ b/counter.ts
@@ -1,3 +1,6 @@
 let n = 0;
+++ n;
+@@ -9,9 +9,9 @@
 --- n;
+diff --git a/x b/x
 done();
`;
    expect(read(patch)).toEqual({ "counter.ts": [2, 3, 5] });
  });

  it("take a group that leaves a count out as one line, and skip the note that a file ends without a line end", () => {
    const patch = `--- a/one.txt
+++ b/one.txt
@@ -1 +1 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;
    expect(read(patch)).toEqual({ "one.txt": [1] });
  });

  it("give a file that moved its new name, and only the lines that changed on the way", () => {
    const patch = `diff --git a/old/name.ts b/new/name.ts
similarity index 90%
rename from old/name.ts
rename to new/name.ts
--- a/old/name.ts
+++ b/new/name.ts
@@ -4,3 +4,3 @@
 keep
-before
+after
 keep
`;
    expect(read(patch)).toEqual({ "new/name.ts": [5] });
  });

  it("read a path with spaces, one that a tool dated, and one that git wrote between quotes", () => {
    const spaced = "--- a/my file.ts\n+++ b/my file.ts\t\n@@ -1 +1 @@\n-a\n+b\n";
    const dated = "--- one.ts\t2026-12-22 10:00:00\n+++ one.ts\t2026-12-22 10:01:00\n@@ -1 +1 @@\n-a\n+b\n";
    const quoted = '--- "a/say \\"hi\\".ts"\n+++ "b/say \\"hi\\".ts"\n@@ -1 +1 @@\n-a\n+b\n';
    const slashed = '--- "a/back\\\\slash.ts"\n+++ "b/back\\\\slash.ts"\n@@ -1 +1 @@\n-a\n+b\n';
    expect(read(slashed)).toEqual({ "back\\slash.ts": [1] });
    expect(read(spaced)).toEqual({ "my file.ts": [1] });
    expect(read(dated)).toEqual({ "one.ts": [1] });
    expect(read(quoted)).toEqual({ 'say "hi".ts': [1] });
  });

  it("leave out a file whose name in the patch could not be read, and go on to the next one", () => {
    const unreadable = '--- "a/not utf-8 \\377.ts"\n+++ "b/not utf-8 \\377.ts"\n@@ -1 +1 @@\n-a\n+b\n';
    const named = "--- a/a.ts\n+++ b/a.ts\n@@ -3 +3 @@\n-a\n+b\n";
    expect(read(`${unreadable}${named}`)).toEqual({ "a.ts": [3] });
  });

  it("are none for a file that only lost lines, for a file that is not text, and for no patch at all", () => {
    const lost = "--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,2 @@\n keep\n-gone\n keep\n";
    const binary = "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";
    expect(read(lost)).toEqual({});
    expect(read(binary)).toEqual({});
    expect(read("")).toEqual({});
  });

  it("go on to the next file after a group that ends in lines that the change removes", () => {
    const patch = `--- a/first.ts
+++ b/first.ts
@@ -1,4 +1,2 @@
 keep
+added
-gone
-gone too
-+++ b/not-a-file.ts
--- a/second.ts
+++ b/second.ts
@@ -7 +7 @@
-old
+new
`;
    expect(read(patch)).toEqual({ "first.ts": [2], "second.ts": [7] });
  });

  it("do not give the lines of a file to the file before it, when the next one has no name of its own", () => {
    const patch = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1 +1 @@
-old
+new
diff --git a/logo.png b/logo.png
@@ -5 +5 @@
-x
+y
`;
    expect(read(patch)).toEqual({ "a.ts": [1] });
  });

  it("are the ones that the generator of patches wrote, under each path that it writes", async () => {
    await fc.assert(
      fc.property(patchWithLines(plainLineText), ({ text, added }) => {
        const linesOfEachPath = [
          ...Map.groupBy(added, ({ file }) => (file.kind === "named" ? file.path : file.kind)),
        ];
        expect(changedLines(text)).toEqual(
          new Map(linesOfEachPath.map(([path, lines]) => [path, new Set(lines.map(({ line }) => line))])),
        );
      }),
    );
  });
});

function removedBy(patch: string): Record<string, number> {
  return Object.fromEntries(readPatch(patch).removed);
}

describe("the lines that a patch takes out", () => {
  it("are counted for each file by the name it had, also for a file that the change removes", () => {
    const patch = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -3,2 +3 @@
-old
-older
+new
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
diff --git a/old/name.ts b/new/name.ts
--- a/old/name.ts
+++ b/new/name.ts
@@ -4,3 +4,2 @@
 keep
-before
 keep
`;
    expect(removedBy(patch)).toEqual({ "a.ts": 2, "gone.ts": 2, "old/name.ts": 1 });
    expect(readPatch(patch).added).toEqual(changedLines(patch));
    expect(read(patch)).toEqual({ "a.ts": [3] });
  });

  it("are counted to the end of a group that ends in them, and in a group of one line that leaves its count out", () => {
    const patch = `--- a/first.ts
+++ b/first.ts
@@ -1,4 +1,2 @@
 keep
+added
-gone
-gone too
-+++ b/not-a-file.ts
--- a/second.ts
+++ b/second.ts
@@ -7 +6,0 @@
-only this
--- a/third.ts
+++ b/third.ts
@@ -2,3 +2,2 @@
 keep
-gone
 keep
`;
    expect(removedBy(patch)).toEqual({ "first.ts": 3, "second.ts": 1, "third.ts": 1 });
    expect(read(patch)).toEqual({ "first.ts": [2] });
  });

  it("are given to no file when the part about a file names none, and to none of the file before it", () => {
    const patch = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1 +1 @@
-old
+new
diff --git a/logo.png b/logo.png
@@ -5 +5 @@
-x
+y
`;
    expect(removedBy(patch)).toEqual({ "a.ts": 1 });
  });

  it("are counted from the line that starts a group, and not from one that only holds its marks further on", () => {
    const patch = "--- a/a.ts\n+++ b/a.ts\nnote @@ -1 +7,2 @@\n@@ -1 +1 @@\n-old\n+new\n";
    expect(read(patch)).toEqual({ "a.ts": [1] });
    expect(removedBy(patch)).toEqual({ "a.ts": 1 });
  });

  it("are none in a patch that only adds, and none in no patch at all", () => {
    expect(removedBy("--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+line\n")).toEqual({});
    expect(removedBy("")).toEqual({});
  });
});

describe("the groups of a patch", () => {
  it("are kept for each file by its name after the change, with where each starts, its length and its rows", () => {
    const patch =
      "--- a/a.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n@@ -9,2 +9,0 @@\n-gone\n-too\n";
    expect([...readPatch(patch).groups]).toEqual([
      [
        "b.ts",
        [
          { start: 1, count: 1, rows: ["-old", "+new"] },
          { start: 9, count: 0, rows: ["-gone", "-too"] },
        ],
      ],
    ]);
  });

  it("are none for a group that names no file after the change", () => {
    expect([...readPatch("--- a/a.ts\n@@ -1 +1 @@\n-old\n+new\n").groups]).toEqual([]);
  });
});
