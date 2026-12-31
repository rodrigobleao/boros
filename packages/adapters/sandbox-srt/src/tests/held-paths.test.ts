import { cpSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { IsolationSchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sandboxFor } from "../sandbox.ts";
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

const workspaces = () => join(home, "workspaces");

describe("the folders that a policy opens to write", () => {
  it("are refused in the same words for every stream, before the workspace of any", () => {
    const { startNext } = holderOf({ writablePaths: ["~/cache"] });
    const another = join(home, "workspaces", "stream-2");
    mkdirSync(another);
    putLinkInPlaceOf(cache);
    putLinkInPlaceOf(workspace);
    for (const cwd of [workspace, another])
      expect(() => startNext({}, cwd)).toThrow(movedInPolicy("~/cache", cache));
  });

  it("are opened by the name of a link of the owner and by where it led when it was learned", () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    const { startNext } = holderOf({ writablePaths: [link] });
    expect(startNext().allowWrite).toEqual([workspace, join(home, "jobs", "job-1", "tmp"), link, cache]);
    unlinkSync(link);
    symlinkSync(elsewhere, link);
    expect(() => startNext()).toThrow(movedInPolicy(link, cache));
  });

  it("are refused from the start when their links go in a circle", () => {
    const circle = join(home, "circle");
    symlinkSync(circle, circle);
    expect(() => holderOf({ writablePaths: [circle], readablePaths: [cache] }).startNext()).toThrow(
      `${circle}: put the folder back, or name its real path in the policy and start boros again. Where it leads could not be told when boros started, so no command is started.`,
    );
  });

  it("are held to where a link that led nowhere pointed, once a folder is there", () => {
    const link = join(home, "link");
    const nowhere = join(home, "nowhere");
    symlinkSync(nowhere, link);
    const { startNext } = holderOf({ writablePaths: [link] });
    mkdirSync(nowhere);
    expect(startNext().allowWrite).toContain(nowhere);
    putLinkInPlaceOf(nowhere);
    expect(() => startNext()).toThrow(movedInPolicy(link, nowhere));
  });

  it("are held to the place that the caller knew, and not to the one they lead to when they are learned", () => {
    putLinkInPlaceOf(cache);
    const knownToCaller = { places: { [cache]: cache } };
    expect(() => holderOf({ writablePaths: [cache] }, knownToCaller).startNext()).toThrow(
      movedInPolicy(cache, cache),
    );
    expect(holderOf({ writablePaths: [cache] }).startNext().allowWrite).toContain(elsewhere);
  });

  it("are refused with the record that the caller has of them, also for a name below one and by its place", () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    const known = {
      places: { [link]: cache, [workspaces()]: workspaces() },
      recordOfPlaces: { [link]: "/data/link.json", [workspaces()]: "/data/workspaces.json" },
    };
    const orRemove = (record: string) => `or remove ${record} to keep the old name, and start boros again.`;
    const byName = holderOf({ writablePaths: [link], readablePaths: [join(cache, "tools")] }, known);
    expect(byName.startNext().allowWrite).toContain(cache);
    putLinkInPlaceOf(join(cache, "tools"));
    expect(() => byName.startNext()).toThrow(`${join(cache, "tools")}: put the folder back at`);
    unlinkSync(join(cache, "tools"));
    putLinkInPlaceOf(link);
    expect(() => byName.startNext()).toThrow(orRemove("/data/link.json"));

    const byPlace = join(elsewhere, "stream-2");
    mkdirSync(byPlace);
    putLinkInPlaceOf(cache);
    expect(() => holderOf({}, known).startNext({}, join(cache, "stream-2"))).toThrow(
      "remove /data/link.json and start boros again.",
    );

    const ofBoros = holderOf({}, known);
    renameSync(workspaces(), join(home, "moved"));
    symlinkSync(join(home, "moved"), workspaces());
    expect(() => ofBoros.startNext()).toThrow("remove /data/workspaces.json and start boros again.");
  });

  it("are held also when they lead into a denied path, and so are opened to write alone", () => {
    const keys = join(home, "keys");
    const agent = join(keys, "agent");
    const link = join(home, "link");
    mkdirSync(agent, { recursive: true });
    symlinkSync(agent, link);
    const { startNext } = holderOf(IsolationSchema.parse({ writablePaths: [link], deniedReadPaths: [keys] }));
    const { allowRead, allowWrite } = startNext();
    expect(allowWrite).toContain(agent);
    expect(allowRead).not.toContain(link);
    putLinkInPlaceOf(agent);
    expect(() => startNext()).toThrow(movedInPolicy(link, agent));
  });

  it("reads a relative path from the workspace too, and opens nothing more for one that lies in it", () => {
    const inside = holderOf({ writablePaths: ["build"], readablePaths: ["tools"] });
    putLinkInPlaceOf(join(workspace, "build"));
    putLinkInPlaceOf(join(workspace, "tools"));
    const { allowRead, allowWrite } = inside.startNext();
    const temp = join(inside.job, "tmp");
    const fromHere = join(process.cwd(), "build");
    expect(allowWrite).toEqual([workspace, temp, fromHere]);
    expect(allowRead).toEqual([workspace, inside.job, repository, join(process.cwd(), "tools"), fromHere]);
  });

  it("are held to where a relative path led from the workspace when the holder was made, before any run", () => {
    const shared = join(home, "workspaces", "shared");
    const { startNext } = holderOf({ writablePaths: ["../shared"] });
    putLinkInPlaceOf(shared);
    expect(() => startNext()).toThrow(movedInPolicy("../shared", shared));
    unlinkSync(shared);
    expect(startNext().allowWrite).toContain(shared);
  });

  it("are opened by a relative path from the workspace that was a link of the owner already", () => {
    putLinkInPlaceOf(join(home, "workspaces", "shared"));
    const { startNext } = holderOf({ writablePaths: ["../shared"] });
    expect(startNext().allowWrite).toEqual(
      expect.arrayContaining([join(home, "workspaces", "shared"), elsewhere]),
    );
  });

  it("are refused when nobody told the holder from where a relative path is read", () => {
    const known = { places: {}, foldersRelativePathsStartIn: [process.cwd()] };
    expect(() => holderOf({ writablePaths: ["../shared"] }, known).startNext()).toThrow(
      "../shared: put the folder back, or name its real path in the policy and start boros again. Where it leads could not be told when boros started, so no command is started.",
    );
  });
});

describe("a path that is denied or protected", () => {
  it.each([
    { closedBy: "deniedReadPaths", list: "denyRead", namedIn: "the policy" },
    { closedBy: "protectedPaths", list: "denyWrite", namedIn: "the policy or the project file" },
  ] as const)(
    "is closed where it led before any command, and no command starts once it leads elsewhere: $closedBy",
    ({ closedBy, list, namedIn }) => {
      const secret = join(cache, "secret");
      const secretBefore = join(home, "secret-before");
      symlinkSync(secretBefore, secret);
      const { startNext } = holderOf({ writablePaths: [cache], [closedBy]: [secret] });
      const before = startNext();
      expect(before[list].slice(-2)).toEqual([secret, secretBefore]);
      mkdirSync(secretBefore);
      expect(startNext()).toEqual(before);
      putLinkInPlaceOf(secret);
      const refusal = movedInPolicy(secret, secretBefore).replace("the policy", namedIn);
      expect(() => startNext()).toThrow(refusal);
    },
  );

  it.each(["deniedReadPaths", "protectedPaths"] as const)(
    "starts no command once a relative one leads elsewhere from the workspace than when the holder was made: %s",
    (closedBy) => {
      const secret = join(home, "workspaces", "secret");
      putLinkInPlaceOf(secret);
      const { startNext } = holderOf({ [closedBy]: ["../secret"] });
      startNext();
      putLinkInPlaceOf(secret, repository);
      expect(() => startNext()).toThrow(`../secret: put the folder back at ${elsewhere}, or`);
    },
  );

  it("is closed by its name alone when it lies in the workspace, whatever a command left there", () => {
    const { startNext } = holderOf({ deniedReadPaths: ["keys"], protectedPaths: ["kept"] });
    const before = startNext();
    for (const name of ["keys", "kept", ".git"]) putLinkInPlaceOf(join(workspace, name));
    expect(startNext()).toEqual(before);
  });

  it("is looked up anew when it goes through no folder that commands may write", () => {
    const secret = join(home, "secret");
    putLinkInPlaceOf(secret);
    const { startNext } = holderOf({ writablePaths: [cache], deniedReadPaths: [secret] });
    startNext();
    putLinkInPlaceOf(secret, repository);
    expect(startNext().denyRead.slice(-2)).toEqual([secret, repository]);
  });

  it("starts no command once the home leads elsewhere, when commands may write the folder that holds it", () => {
    const real = join(root, "real-home");
    renameSync(home, real);
    symlinkSync(real, home);
    const { startNext } = holderOf({ writablePaths: [root] }, { places: {} });
    expect(startNext().denyRead).toEqual([home, real]);
    const copy = join(root, "copy-of-home");
    cpSync(real, copy, { recursive: true });
    unlinkSync(home);
    symlinkSync(copy, home);
    expect(() => startNext()).toThrow(`${home}: put the folder back at ${real}. It no longer leads there`);
  });

  it("starts no command once the repository or the patch of the round leads elsewhere, also where it is denied", () => {
    const inCache = join(cache, "shop.git");
    const patch = join(cache, "stream-1.patch");
    const { startNext } = holderOf({ writablePaths: [cache], deniedReadPaths: [inCache, patch] });
    const round = { repository: inCache, patch };
    startNext(round);
    putLinkInPlaceOf(patch);
    expect(() => startNext(round)).toThrow(`${patch}: put the folder back at ${patch}. It no longer`);
    unlinkSync(patch);
    putLinkInPlaceOf(inCache);
    expect(() => startNext(round)).toThrow(`${inCache}: put the folder back at ${inCache}, or`);
    expect(() => startNext(round)).toThrow("in the project file and");
  });

  it("is read from the folder boros was started in and from the workspace when it is relative", () => {
    const { denyRead, denyWrite } = holderOf({
      deniedReadPaths: ["keys"],
      protectedPaths: ["~/kept", "kept"],
    }).startNext();
    expect(denyRead).toEqual([home, join(process.cwd(), "keys"), join(workspace, "keys")]);
    expect(denyWrite.slice(-3)).toEqual([
      join(home, "kept"),
      join(process.cwd(), "kept"),
      join(workspace, "kept"),
    ]);
    expect(relative(home, denyWrite[1] ?? "")).toBe("shop.git");
  });
});

describe("the folders of a job", () => {
  it("leaves the disk as it is until the command is about to start", () => {
    const { job, startNext } = holderOf({});
    const spec = { program: "/usr/bin/true", args: [], cwd: workspace, env: {}, timeoutMs: 1_000 };
    sandboxFor(IsolationSchema.parse({}), home)({ repository })(spec, job);
    expect(existsSync(job)).toBe(false);
    startNext();
    expect(existsSync(join(job, "tmp"))).toBe(true);
  });

  it("are refused where a folder above them, that commands may write, holds a link on the way", () => {
    const shared = join(home, "workspaces");
    const { startNext } = holderOf({ writablePaths: [home] });
    putLinkInPlaceOf(shared);
    mkdirSync(join(elsewhere, "stream-1"));
    expect(() => startNext()).toThrow(`${workspace}: take away what is there and put the folder back.`);
  });

  it("are refused where the link on the way is above the temporary folder", () => {
    const { job, startNext } = holderOf({ writablePaths: [home] });
    putLinkInPlaceOf(join(home, "jobs"));
    expect(() => startNext()).toThrow(
      `${join(job, "tmp")}: take away what is there and put the folder back.`,
    );
  });

  it("are refused when the temporary folder is a link that leads nowhere, which is no missing folder", () => {
    const { job, startNext } = holderOf({});
    mkdirSync(job, { recursive: true });
    symlinkSync(join(home, "nowhere", "deep"), join(job, "tmp"));
    expect(() => startNext()).toThrow(
      `${join(job, "tmp")}: take away what is there and put the folder back.`,
    );
    expect(existsSync(join(home, "nowhere"))).toBe(false);
  });
});
