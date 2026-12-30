import { relative } from "node:path";
import { describe, expect, it } from "vitest";
import { deniedOnThisMachine, foldersRelativePathsStartIn, isolationOn, settingsFrom } from "../settings.ts";

const machine = {
  home: "/home/ana",
  foldersRelativePathsStartIn: foldersRelativePathsStartIn("/data/boros"),
  repositories: ["/repositories/shop.git"],
  denied: deniedOnThisMachine("/home/ana", "/data/boros"),
  readable: [],
};

function openToWrite(path: string): readonly string[] {
  return isolationOn(settingsFrom({ isolation: { writablePaths: [path] } }).isolation, machine).writablePaths;
}

function nameFromHere(path: string): string {
  return relative(process.cwd(), path);
}

describe("a relative path that the policy opens to write", () => {
  it.each([
    ["../../boros.db", "/data/boros/boros.db"],
    ["../../backups/old", "/data/boros/backups"],
    ["../..", "/data/boros/boros.db"],
  ])("is never %s, which from a workspace would open %s", (path, closed) => {
    expect(() => openToWrite(path)).toThrow(
      `${path} cannot be opened to write: it is, holds or lies in ${closed}, which no run may read.`,
    );
  });

  it("is never the home or a closed path, named from the folder that boros was started in", () => {
    const [home, keys, shop] = ["/home/ana", "/home/ana/.ssh", "/repositories"].map(nameFromHere);
    expect(() => openToWrite(`${home}`)).toThrow(
      `${home} cannot be opened to write: it is, or holds, the home of the user, /home/ana.`,
    );
    expect(() => openToWrite(`${keys}`)).toThrow(
      `${keys} cannot be opened to write: it is, holds or lies in /home/ana/.ssh, which no run may read.`,
    );
    expect(() => openToWrite(`${shop}`)).toThrow(
      `${shop} cannot be opened to write: it is, holds or lies in /repositories/shop.git, which no run may write.`,
    );
  });

  it.each([".", "node_modules/.cache"])("may be %s when it opens nothing that is closed", (path) => {
    expect(openToWrite(path)).toEqual([path]);
  });
});
