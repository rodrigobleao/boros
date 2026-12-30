import { mkdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeHomeWithHolder, movedInPolicy } from "../testing/home-with-holder.ts";

type HomeWithHolder = ReturnType<typeof makeHomeWithHolder>;
let root: HomeWithHolder["root"];
let home: HomeWithHolder["home"];
let workspace: HomeWithHolder["workspace"];
let cache: HomeWithHolder["cache"];
let elsewhere: HomeWithHolder["elsewhere"];
let repository: HomeWithHolder["repository"];
let holderOf: HomeWithHolder["holderOf"];
let putLinkInPlaceOf: HomeWithHolder["putLinkInPlaceOf"];
beforeEach(() => {
  ({ root, home, workspace, cache, elsewhere, repository, holderOf, putLinkInPlaceOf } =
    makeHomeWithHolder());
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const movedInProject = (named: string) => movedInPolicy(named, named).replace("policy", "project file");

describe("a path that is opened to read", () => {
  it("is held to its place when it goes through a folder that commands may write", () => {
    const tool = join(cache, "tool");
    const link = join(home, "tool-by-link");
    mkdirSync(tool);
    symlinkSync(tool, link);
    const { startNext } = holderOf({ writablePaths: [cache], readablePaths: [link] });
    expect(startNext().allowRead).toEqual([
      ...[workspace, join(home, "jobs", "job-1"), repository],
      ...[link, tool, cache],
    ]);
    putLinkInPlaceOf(tool);
    expect(() => startNext()).toThrow(movedInPolicy(link, tool));
  });

  it("is held when it goes through a link that lies in such a folder and leads out of it", () => {
    const current = join(cache, "current");
    symlinkSync(elsewhere, current);
    const { startNext } = holderOf({ writablePaths: [cache], readablePaths: [current] });
    expect(startNext().allowRead).toContain(elsewhere);
    putLinkInPlaceOf(current, repository);
    expect(() => startNext()).toThrow(movedInPolicy(current, elsewhere));
  });

  it("is held when it is named by the place of a folder that the policy names by a link", () => {
    const link = join(home, "link");
    const tool = join(cache, "tool");
    const inCache = join(cache, "shop.git");
    symlinkSync(cache, link);
    const { startNext } = holderOf({ writablePaths: [link], readablePaths: [tool] });
    startNext({ repository: inCache });
    putLinkInPlaceOf(inCache);
    expect(() => startNext({ repository: inCache })).toThrow(movedInProject(inCache));
    putLinkInPlaceOf(tool);
    expect(() => startNext()).toThrow(movedInPolicy(tool, tool));
  });

  it("is held when its own link leads into a folder that the policy names by another link", () => {
    const link = join(home, "link");
    const tool = join(cache, "tool");
    const toolByLink = join(home, "tool-by-link");
    symlinkSync(cache, link);
    symlinkSync(tool, toolByLink);
    const { startNext } = holderOf({ writablePaths: [link], readablePaths: [toolByLink] });
    startNext();
    putLinkInPlaceOf(tool);
    expect(() => startNext()).toThrow(movedInPolicy(toolByLink, tool));
  });

  it("is held when it goes through the name of a folder that led elsewhere than the caller knew", () => {
    const link = join(home, "link");
    const toolByLink = join(home, "tool-by-link");
    symlinkSync(elsewhere, link);
    symlinkSync(join(link, "tool"), toolByLink);
    const paths = { writablePaths: [link], readablePaths: [toolByLink] };
    const { startNext } = holderOf(paths, { places: { [link]: cache } });
    unlinkSync(link);
    symlinkSync(cache, link);
    expect(() => startNext()).toThrow(movedInPolicy(toolByLink, join(elsewhere, "tool")));
  });

  it("is held to the place of the nearest folder above it, when the policy opens one inside another", () => {
    const inner = join(cache, "inner");
    symlinkSync(elsewhere, inner);
    const { startNext } = holderOf({ writablePaths: [cache, inner] });
    const inInner = join(inner, "shop.git");
    expect(startNext({ repository: inInner }).allowRead).toContain(join(elsewhere, "shop.git"));
  });

  it("is held to the place that the caller knew", () => {
    const tool = join(cache, "tool");
    putLinkInPlaceOf(tool);
    const paths = { writablePaths: [cache], readablePaths: [tool] };
    expect(() => holderOf(paths, { places: { [tool]: tool } }).startNext()).toThrow(
      movedInPolicy(tool, tool),
    );
    expect(holderOf(paths).startNext().allowRead).toContain(elsewhere);
  });

  it("is held to where a relative path led from the workspace, also by a link of the owner", () => {
    const tools = join(home, "workspaces", "tools");
    putLinkInPlaceOf(tools);
    const { startNext } = holderOf({ readablePaths: ["../tools"] });
    expect(startNext().allowRead).toEqual(expect.arrayContaining([tools, elsewhere]));
    putLinkInPlaceOf(tools, cache);
    expect(() => startNext()).toThrow(movedInPolicy("../tools", elsewhere));
  });

  it("is looked up anew when it goes through none, since no command can change it", () => {
    const link = join(home, "tools");
    symlinkSync(elsewhere, link);
    const { startNext } = holderOf({ writablePaths: [cache], readablePaths: [link] });
    expect(startNext().allowRead).toContain(elsewhere);
    const newer = join(home, "newer");
    mkdirSync(newer);
    putLinkInPlaceOf(link, newer);
    const { allowRead } = startNext();
    expect(allowRead).toContain(newer);
    expect(allowRead).not.toContain(elsewhere);
  });

  it("is held when it is the repository or the patch of the round, inside a folder that commands may write", () => {
    const inCache = join(cache, "shop.git");
    const patch = join(cache, "stream-1.patch");
    const { startNext } = holderOf({ writablePaths: [cache], protectedPaths: [inCache] });
    const { allowRead, denyWrite } = startNext({ repository: inCache, patch });
    expect(allowRead).toEqual(expect.arrayContaining([inCache, patch]));
    expect(denyWrite).toEqual([join(workspace, ".git"), inCache, patch, inCache]);

    putLinkInPlaceOf(patch);
    expect(() => startNext({ repository: inCache, patch })).toThrow(
      `${patch}: put the folder back at ${patch}. It no longer leads there, as it did when boros started, so no command is started.`,
    );
    putLinkInPlaceOf(inCache);
    expect(() => startNext({ repository: inCache })).toThrow(movedInProject(inCache));
  });

  it("does not keep a command from starting when it lies in a denied path, and so is not opened", () => {
    const denied = join(cache, "denied");
    const inDenied = join(denied, "tool");
    mkdirSync(denied);
    const { startNext } = holderOf({
      writablePaths: [cache],
      readablePaths: [inDenied],
      deniedReadPaths: [denied],
    });
    putLinkInPlaceOf(inDenied);
    expect(startNext().allowRead).not.toContain(inDenied);
  });
});
