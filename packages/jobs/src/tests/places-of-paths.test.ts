import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  followPathToItsPlace,
  learnPlacesOfPaths,
  type PathHeldToPlace,
  PathLeadsElsewhere,
  refusePathThatLeadsElsewhere,
  refuseWhatIsNoRealFolder,
} from "../places-of-paths.ts";

const MOST_LINKS = 40;

let root = "";
let real = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "boros-places-")));
  real = join(root, "real");
  mkdirSync(real);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const placeOf = (path: string) => followPathToItsPlace(path).place;

function linkTo(target: string, name = "link"): string {
  const link = join(root, name);
  symlinkSync(target, link);
  return link;
}

describe("the place of a path", () => {
  it("is the path itself where no link is on the way, and the root for the root", () => {
    expect(placeOf(real)).toBe(real);
    expect(placeOf("/")).toBe("/");
  });

  it("is what a link on the way leads to, by its whole path or from where the link lies", () => {
    expect(placeOf(join(linkTo(real, "whole"), "cache"))).toBe(join(real, "cache"));
    expect(placeOf(join(linkTo(".//./real/", "beside"), "cache"))).toBe(join(real, "cache"));
    expect(placeOf(linkTo("/", "to-the-root"))).toBe("/");
  });

  it("is read from the folder boros was started in when the path is relative", () => {
    expect(placeOf(relative(process.cwd(), real))).toBe(real);
  });

  it("is that of the nearest folder above and the rest, for a folder that is not there yet", () => {
    expect(placeOf(join(linkTo(real), "not", "yet"))).toBe(join(real, "not", "yet"));
  });

  it("is where a link that leads nowhere points, and not where the link lies", () => {
    expect(placeOf(join(linkTo(join(root, "nowhere")), "cache"))).toBe(join(root, "nowhere", "cache"));
  });

  it("is the name below a file, where no folder can be", () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(placeOf(join(file, "cache"))).toBe(join(file, "cache"));
  });

  it("reads the .. in a link from the real folder it reached, as the system does", () => {
    mkdirSync(join(real, "deep"));
    linkTo(join(real, "deep"), "inner");
    const link = linkTo("inner/../beside");
    mkdirSync(join(real, "beside"));
    expect(placeOf(link)).toBe(realpathSync.native(link));
    expect(placeOf(link)).toBe(join(real, "beside"));
  });

  it("cannot be told of a link in a circle", () => {
    linkTo("two", "one");
    expect(placeOf(join(linkTo("one", "two"), "cache"))).toBeNull();
  });

  it("is told past as many links as the system follows, and not past one more", () => {
    linkTo("real", "link-1");
    for (let n = 2; n <= MOST_LINKS + 1; n++) linkTo(`link-${n - 1}`, `link-${n}`);
    expect(placeOf(join(root, `link-${MOST_LINKS}`))).toBe(real);
    expect(placeOf(join(root, `link-${MOST_LINKS + 1}`))).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0)("cannot be told below a folder that lets nobody look in", () => {
    const above = followPathToItsPlace(real).locations;
    chmodSync(real, 0o000);
    try {
      expect(followPathToItsPlace(join(real, "cache"))).toEqual({
        place: null,
        locations: [...above, join(real, "cache")],
      });
    } finally {
      chmodSync(real, 0o700);
    }
  });

  it("comes with each name that was gone through, a link by where it lies", () => {
    const link = linkTo("real");
    const above = followPathToItsPlace(root).locations;
    expect(followPathToItsPlace(join(link, "cache")).locations).toEqual([
      ...above,
      link,
      real,
      join(real, "cache"),
    ]);
  });
});

describe("the places that are learned", () => {
  it("are plain data, by the whole name of each path", () => {
    const link = linkTo("real");
    linkTo("circle", "circle");
    const learned = learnPlacesOfPaths([`${link}/`, join(root, "circle"), relative(process.cwd(), real)]);
    expect(JSON.parse(JSON.stringify(learned))).toEqual({
      [link]: real,
      [join(root, "circle")]: null,
      [real]: real,
    });
  });
});

function refusalOf(refuse: () => void): string {
  try {
    refuse();
  } catch (failure) {
    if (failure instanceof PathLeadsElsewhere) return failure.message;
    throw failure;
  }
  return "nothing was refused";
}

describe("a path that is held to its place", () => {
  const refusalOfHeld = (held: Omit<PathHeldToPlace, "named">) =>
    refusalOf(() => refusePathThatLeadsElsewhere({ named: "~/cache", ...held }));

  it("is not refused while it leads there, also by a link or when nothing is there any more", () => {
    const path = linkTo("real");
    expect(refusalOfHeld({ path, place: real })).toBe("nothing was refused");
    rmdirSync(real);
    expect(refusalOfHeld({ path, place: real })).toBe("nothing was refused");
  });

  it("is refused once it leads elsewhere, by its name in the policy and with what to do", () => {
    rmdirSync(real);
    linkTo(root, "real");
    expect(refusalOfHeld({ path: real, place: real, namedIn: "the policy" })).toBe(
      `~/cache: put the folder back at ${real}, or, if you moved it, name its real path in the policy and start boros again. It no longer leads there, as it did when boros started, so no command is started.`,
    );
    expect(refusalOfHeld({ path: real, place: real })).toBe(
      `~/cache: put the folder back at ${real}. It no longer leads there, as it did when boros started, so no command is started.`,
    );
  });

  it("is refused while its place could not be told when it was learned", () => {
    expect(refusalOfHeld({ path: real, place: null, namedIn: "the project file" })).toBe(
      "~/cache: put the folder back, or name its real path in the project file and start boros again. Where it leads could not be told when boros started, so no command is started.",
    );
    expect(refusalOfHeld({ path: real, place: null })).toBe(
      "~/cache: put the folder back, or start boros again. Where it leads could not be told when boros started, so no command is started.",
    );
  });
});

describe("a folder that boros made", () => {
  const REFUSED =
    ": take away what is there and put the folder back. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.";
  const refusalOfFolder = (path: string, place?: string | null) =>
    refusalOf(() => refuseWhatIsNoRealFolder(path, place));

  it("is not refused while it is a real folder at its place, or one whose place nobody knew", () => {
    expect(refusalOfFolder(real, real)).toBe("nothing was refused");
    expect(refusalOfFolder(real)).toBe("nothing was refused");
  });

  it("is refused once it is a link, a file or gone, also when its place is not known", () => {
    const link = linkTo("real");
    expect(refusalOfFolder(link, real)).toBe(`${link}${REFUSED}`);
    expect(refusalOfFolder(link)).toBe(`${link}${REFUSED}`);
    unlinkSync(link);
    expect(refusalOfFolder(link)).toBe(`${link}${REFUSED}`);
    writeFileSync(link, "");
    expect(refusalOfFolder(link)).toBe(`${link}${REFUSED}`);
  });

  it("is refused when a folder above it leads elsewhere, or its place could not be told", () => {
    mkdirSync(join(real, "workspace"));
    const path = join(linkTo("real"), "workspace");
    expect(readdirSync(path)).toEqual([]);
    expect(refusalOfFolder(path, path)).toBe(`${path}${REFUSED}`);
    expect(refusalOfFolder(path, null)).toBe(`${path}${REFUSED}`);
  });
});
