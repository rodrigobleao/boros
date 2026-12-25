import { describe, expect, it } from "vitest";
import { patchBetweenFiles } from "./files-patch.ts";

describe("the patch between two sets of files, as the world in memory writes it", () => {
  it("is written as git writes one, with each file whole: one that is new, one that changed and one that lost its lines", () => {
    const before = new Map([
      ["emptied.txt", "gone\n"],
      ["prices.txt", "10\nlast"],
      ["same.txt", "same\n"],
    ]);
    const after = new Map([
      ["emptied.txt", ""],
      ["new.txt", "a book\n"],
      ["prices.txt", "12\nlast"],
      ["same.txt", "same\n"],
    ]);

    expect(patchBetweenFiles(before, after).split("\n")).toEqual([
      "diff --git a/emptied.txt b/emptied.txt",
      "--- a/emptied.txt",
      "+++ b/emptied.txt",
      "@@ -1,1 +0,0 @@",
      "-gone",
      "diff --git a/new.txt b/new.txt",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,1 @@",
      "+a book",
      "diff --git a/prices.txt b/prices.txt",
      "--- a/prices.txt",
      "+++ b/prices.txt",
      "@@ -1,2 +1,2 @@",
      "-10",
      "+12",
      " last",
      "\\ No newline at end of file",
      "",
    ]);
  });
});
