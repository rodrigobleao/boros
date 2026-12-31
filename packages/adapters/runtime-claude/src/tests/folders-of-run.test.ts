import { chmodSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { RunRequest } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchFoldersOfRun } from "../folders-of-run.ts";
import {
  type FoldersOfTest,
  makeFoldersOfRun,
  putFolderBack,
  replaceByLink,
  requestWithPlaces,
} from "../testing/folders-of-run.ts";

let folders: FoldersOfTest;
beforeEach(() => {
  folders = makeFoldersOfRun();
});
afterEach(() => {
  vi.unstubAllEnvs();
  chmodSync(folders.workspaces, 0o700);
  rmSync(folders.root, { recursive: true, force: true });
});

function withoutPlaces(isolation: Readonly<Record<string, unknown>>, parts: Partial<RunRequest> = {}) {
  const { knownPlaces: _leftOutByOlderBoros, ...request } = requestWithPlaces(folders, isolation, parts);
  return request;
}

const whyNothingStarts = (request: RunRequest) => watchFoldersOfRun(request)();

const notOnRecord = (named: string, namedIn = "the policy") =>
  `${named}: put a real folder there, or name its real path in ${namedIn}, and start boros again. Where it led before any command ran is not on record, and its name is not its real path now, so no command is started.`;

describe("a folder that the isolation opens to write, with its place on record", () => {
  it("starts no command once it leads elsewhere, and names the folder, what to do and the record", () => {
    const { cache, elsewhere, root } = folders;
    const asked = requestWithPlaces(folders, { writablePaths: [cache] });
    const record = join(root, "record.json");
    const places = { [cache]: cache };
    const request = { ...asked, knownPlaces: { places, recordOfPlaces: { [cache]: record } } };
    expect(whyNothingStarts(request)).toBeUndefined();
    replaceByLink(cache, elsewhere);
    expect(whyNothingStarts(request)).toBe(
      `${cache}: put the folder back at ${cache}, or, if you moved it, name its real path in the policy, or remove ${record} to keep the old name, and start boros again. It no longer leads there, as it did when boros first saw that name, so no command is started.`,
    );
  });

  it("goes on being refused in one session, though it was put back, and is accepted by the next", () => {
    const { cache, elsewhere } = folders;
    const request = requestWithPlaces(folders, { writablePaths: [cache] });
    const explain = watchFoldersOfRun(request);
    expect(explain()).toBeUndefined();
    replaceByLink(cache, elsewhere);
    const why = explain();
    expect(why).toMatch(new RegExp(`^${cache}: `));
    putFolderBack(cache);
    expect(explain()).toBe(why);
    expect(whyNothingStarts(request)).toBeUndefined();
  });

  it("is the one that the session goes on being refused for, though it was put back and another changed", () => {
    const { cache, elsewhere, workspace } = folders;
    const explain = watchFoldersOfRun(requestWithPlaces(folders, { writablePaths: [cache] }));
    replaceByLink(cache, elsewhere);
    const why = explain();
    putFolderBack(cache);
    replaceByLink(workspace, elsewhere);
    expect(why).toMatch(new RegExp(`^${cache}: `));
    expect(explain()).toBe(why);
  });

  it("is judged from the folder boros was started in and from the workspace, when its name is relative", () => {
    const { cache, elsewhere, workspace } = folders;
    const fromHere = relative(process.cwd(), cache);
    const fromWorkspace = relative(workspace, cache);
    const places = { [cache]: cache };
    for (const named of [fromHere, fromWorkspace]) {
      const known = { knownPlaces: { places, recordOfPlaces: {} } };
      const request = requestWithPlaces(folders, { writablePaths: [named] }, known);
      expect(whyNothingStarts(request)).toBeUndefined();
      replaceByLink(cache, elsewhere);
      expect(whyNothingStarts(request)).toMatch(new RegExp(`^${named.replaceAll(".", "\\.")}: `));
      putFolderBack(cache);
    }
  });

  it("is judged in the home that the variables of the project give, or in the one of the user", () => {
    const { root, cache, elsewhere } = folders;
    const isolation = { writablePaths: ["~/cache"] };
    const request = withoutPlaces(isolation, { environment: { HOME: root } });
    expect(whyNothingStarts(request)).toBeUndefined();
    replaceByLink(cache, elsewhere);
    expect(whyNothingStarts(request)).toBe(notOnRecord("~/cache"));
    expect(whyNothingStarts(withoutPlaces(isolation))).toBeUndefined();
    vi.stubEnv("HOME", root);
    expect(homedir()).toBe(root);
    expect(whyNothingStarts(withoutPlaces(isolation))).toBe(notOnRecord("~/cache"));
  });
});

describe("a path that goes through a folder opened to write", () => {
  it.each([
    ["readablePaths", "the policy"],
    ["deniedReadPaths", "the policy"],
    ["protectedPaths", "the policy or the project file"],
  ])("starts no command once it leads elsewhere, when it is one of %s", (list, namedIn) => {
    const { cache, elsewhere, root } = folders;
    const named = join(root, "named");
    const inside = join(cache, "tools");
    mkdirSync(inside);
    symlinkSync(inside, named);
    const asked = requestWithPlaces(folders, { writablePaths: [cache], [list]: [named] });
    const places = { [cache]: cache, [named]: inside };
    const request = { ...asked, knownPlaces: { places, recordOfPlaces: {} } };
    expect(whyNothingStarts(request)).toBeUndefined();
    replaceByLink(inside, elsewhere);
    expect(whyNothingStarts(request)).toBe(
      `${named}: put the folder back at ${inside}, or, if you moved it, name its real path in ${namedIn} and start boros again. It no longer leads there, as it did when boros started, so no command is started.`,
    );
    const { knownPlaces: _none, ...unknown } = request;
    expect(whyNothingStarts(unknown)).toBe(notOnRecord(named, namedIn));
  });

  it("is looked up as it is when it goes through no such folder, since no command can change it", () => {
    const { cache, elsewhere, root } = folders;
    const link = join(root, "link-of-owner");
    symlinkSync(elsewhere, link);
    const isolation = { writablePaths: [cache], readablePaths: [link] };
    expect(whyNothingStarts(withoutPlaces(isolation))).toBeUndefined();
  });
});

describe("a folder with no place on record, as in a request of an older boros", () => {
  it("is accepted when its name is its real path, and when it is not there yet and no link is on the way", () => {
    const { cache, root } = folders;
    const writablePaths = [cache, join(root, "to-come", "deep")];
    expect(whyNothingStarts(withoutPlaces({ writablePaths }))).toBeUndefined();
  });

  it("is refused when it is a link, there or not, or when a link is on the way to it", () => {
    const { elsewhere, root } = folders;
    const [link, dangling] = [join(root, "link"), join(root, "dangling")];
    symlinkSync(elsewhere, link);
    symlinkSync(join(root, "nowhere"), dangling);
    for (const named of [link, dangling, join(link, "to-come")])
      expect(whyNothingStarts(withoutPlaces({ writablePaths: [named] }))).toBe(notOnRecord(named));
  });
});

describe("the workspace of a run", () => {
  const takeAwayAndPutBack =
    "take away what is there and put the folder back. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.";

  it("starts no command when it is a link, or when nothing is there", () => {
    const { workspace, elsewhere } = folders;
    const request = withoutPlaces({});
    replaceByLink(workspace, elsewhere);
    expect(whyNothingStarts(request)).toBe(`${workspace}: ${takeAwayAndPutBack}`);
    unlinkSync(workspace);
    expect(whyNothingStarts(request)).toBe(`${workspace}: ${takeAwayAndPutBack}`);
  });

  it("starts no command when a folder above it leads elsewhere than on record", () => {
    const { workspace, workspaces, elsewhere } = folders;
    const record = join(folders.root, "record.json");
    const knownPlaces = { places: { [workspaces]: workspaces }, recordOfPlaces: { [workspaces]: record } };
    const request = requestWithPlaces(folders, {}, { knownPlaces });
    expect(whyNothingStarts(request)).toBeUndefined();
    mkdirSync(join(elsewhere, "stream-1"));
    replaceByLink(workspaces, elsewhere);
    expect(whyNothingStarts(request)).toBe(
      `${workspace}: take away what is there and put the folder back, or, if you moved a folder above it, remove ${record} and start boros again. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.`,
    );
    expect(whyNothingStarts(withoutPlaces({}))).toBeUndefined();
  });

  it("is held to where it was when the run started, when no place is on record", () => {
    const { workspace, workspaces, elsewhere } = folders;
    const explain = watchFoldersOfRun(withoutPlaces({}));
    expect(explain()).toBeUndefined();
    mkdirSync(join(elsewhere, "stream-1"));
    replaceByLink(workspaces, elsewhere);
    expect(explain()).toBe(`${workspace}: ${takeAwayAndPutBack}`);
  });

  it("starts no command where the system does not let boros look, and says so", () => {
    const { workspace, workspaces } = folders;
    chmodSync(workspaces, 0o000);
    const why = whyNothingStarts(withoutPlaces({}));
    expect(why).toContain(
      `${workspace}: let boros look at this folder. It cannot tell what is there, so no command is started: `,
    );
    expect(why).toContain("EACCES");
  });

  it("starts in a repository that its owner named by a link, since no command may write there", () => {
    const { workspace, elsewhere, root } = folders;
    const repository = join(root, "shop.git");
    symlinkSync(elsewhere, repository);
    const asked = requestWithPlaces(folders, { protectedPaths: [repository] });
    const inRepository = { ...asked, workspace: { ...asked.workspace, path: repository } };
    expect(whyNothingStarts(inRepository)).toBeUndefined();
    const openedAsAnyOther = {
      ...inRepository,
      isolation: { ...asked.isolation, protectedPaths: [workspace] },
    };
    expect(whyNothingStarts(openedAsAnyOther)).toBe(`${repository}: ${takeAwayAndPutBack}`);
  });
});
