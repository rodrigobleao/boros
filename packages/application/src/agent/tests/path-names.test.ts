import { describe, expect, it } from "vitest";
import { foldPathName, listNamesOfPath } from "../path-names.ts";

describe("the name of a path, folded", () => {
  it.each([
    ["/home/ana/.cache", "/home/ana/.cache"],
    ["/home/ana/.cache//", "/home/ana/.cache"],
    ["//home/./ana//.cache/.", "/home/ana/.cache"],
    ["/home/ana/.cache/../.ssh", "/home/ana/.ssh"],
    ["/home/ana/.cache/..", "/home/ana"],
    ["/../..", ""],
    ["/", ""],
    ["~", "/home/ana"],
    ["~/", "/home/ana"],
    ["~/.cache", "/home/ana/.cache"],
    ["~/../bob", "/home/bob"],
    ["~bob/.cache", "~bob/.cache"],
    ["/srv/~/kept", "/srv/~/kept"],
    ["cache/../kept", "cache/../kept"],
  ])("turns %s into %s", (written, folded) => {
    expect(foldPathName(written, "/home/ana")).toBe(folded);
  });

  it("holds the home as it is spelled, whatever its characters", () => {
    expect(foldPathName("~/.cache", "/home/$&/ana")).toBe("/home/$&/ana/.cache");
  });
});

describe("the names that a path may have on a machine", () => {
  const machine = { home: "/home/ana", foldersRelativePathsStartIn: ["/home/ana/project", "/data/shop"] };

  it.each([
    ["/srv/./kept", ["/srv/kept"]],
    ["/", [""]],
    ["~/kept", ["/home/ana/kept"]],
    ["../kept", ["../kept", "/home/ana/kept", "/data/kept"]],
    [".", [".", "/home/ana/project", "/data/shop"]],
  ])("of %s are %j", (path, names) => {
    expect(listNamesOfPath(path, machine)).toEqual(names);
  });
});
