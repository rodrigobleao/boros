import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectConfigSchema } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { putLinkInPlaceOf } from "../../testing/known-places-bench.ts";
import { makeOpenedFoldersBench, OPENED_FOLDERS, tellAllRight } from "../../testing/opened-folders-bench.ts";

let bench: ReturnType<typeof makeOpenedFoldersBench>;
let root: string;
let home: string;
let dataDir: string;
let cache: string;
let elsewhere: string;
beforeEach(() => {
  bench = makeOpenedFoldersBench();
  ({ root, home, dataDir, cache, elsewhere } = bench);
});
afterEach(() => bench.remove());

describe("a look at the workspaces of the streams", () => {
  const workspaceRefused = (stream: string, where: string, leads: string, more = "", moreAdvice = "") => ({
    name: OPENED_FOLDERS,
    where,
    status: "wrong",
    seen: `The workspace of the stream ${stream} is no longer the real folder that boros made: no command that opens it will start.`,
    said: `${leads}${where}: take away what is there and put the folder back${more}. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.`,
    advice: `This concerns the stream ${stream} and no other: take away what is there and put the folder back${moreAdvice}.`,
  });

  it("finds wrong each that is a link or a file, in the order of their names, and says whose it is", async () => {
    bench.keep({});
    bench.makeWorkspace("stream-3");
    const linked = bench.makeWorkspace("stream-2");
    putLinkInPlaceOf(linked, elsewhere);
    const file = join(dataDir, "workspaces", "stream-1");
    writeFileSync(file, "");
    expect(await bench.look({})).toEqual([
      workspaceRefused("stream-1", file, ""),
      workspaceRefused("stream-2", linked, `It leads to ${elsewhere} now.\n`),
    ]);
  });

  it("finds wrong each below a folder that leads elsewhere, with the record to remove", async () => {
    bench.makeWorkspace("stream-1");
    bench.keep({});
    const workspaces = join(dataDir, "workspaces");
    mkdirSync(join(elsewhere, "stream-1"));
    putLinkInPlaceOf(workspaces, elsewhere);
    const orIfMoved = (record: string) =>
      `, or, if you moved a folder above it, remove ${record} and start boros again`;
    expect(await bench.look({})).toEqual([
      workspaceRefused(
        "stream-1",
        join(workspaces, "stream-1"),
        `It leads to ${join(elsewhere, "stream-1")} now.\n`,
        orIfMoved(bench.fileOf(workspaces)),
        orIfMoved("the file that keeps its place"),
      ),
    ]);
  });

  it("takes no folder of boros itself, which is beside them, for one", async () => {
    mkdirSync(join(dataDir, "workspaces", ".exports"), { recursive: true });
    expect(await bench.look({})).toMatchObject([{ status: "absent" }]);
  });

  it("are all that is looked at when the isolation could not be read", async () => {
    bench.keep({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, elsewhere);
    expect(await bench.lookWith({ projects: [] })).toEqual([
      { name: OPENED_FOLDERS, status: "absent", seen: "No stream has a workspace here." },
    ]);
    const workspace = bench.makeWorkspace("stream-1");
    expect(await bench.lookWith({ projects: [] })).toEqual([
      tellAllRight("1 folder was looked at, and it leads where it should."),
    ]);
    putLinkInPlaceOf(workspace, elsewhere);
    expect(await bench.lookWith({ projects: [] })).toMatchObject([{ status: "wrong", where: workspace }]);
  });

  it("are not taken for none when the system does not let boros list them", async () => {
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, "workspaces"), "");
    expect(await bench.look({})).toMatchObject([
      { name: OPENED_FOLDERS, status: "wrong", said: expect.stringContaining("ENOTDIR") },
    ]);
  });
});

describe("a record of a known place that cannot be read", () => {
  const notRead = (name: string, why: string) => ({
    name: OPENED_FOLDERS,
    where: bench.fileOf(name),
    status: "wrong",
    seen: "The record of where a folder led when boros first saw it cannot be read: no command of a gate or a setup will start.",
    said: `${bench.fileOf(name)}: mend this file, or see that ${name} leads where it should and remove the file, and start boros again. It keeps where that path led when boros first saw it, and it cannot be read, so no command is started: ${why}`,
    advice:
      "Mend this file, or see that the path that it is of leads where it should and remove the file, and start boros again.",
  });

  it("is wrong and names its file, and the other folders are still judged", async () => {
    const other = join(home, "other");
    mkdirSync(other);
    const isolation = { writablePaths: [cache, other], deniedReadPaths: ["~/hidden"] };
    bench.keep(isolation);
    writeFileSync(bench.fileOf(cache), `{"name":"${cache}","pla`);
    putLinkInPlaceOf(other, elsewhere);
    expect(await bench.look(isolation)).toMatchObject([
      notRead(cache, "it does not hold the place of that path."),
      { status: "wrong", where: other },
    ]);
  });

  it("is wrong too when a link that leads nowhere is in its place, as the next start finds it", async () => {
    mkdirSync(bench.records, { recursive: true });
    symlinkSync(join(root, "nowhere"), bench.fileOf(cache));
    expect(await bench.look({ writablePaths: [cache] })).toEqual([
      notRead(cache, "what is there is no file."),
    ]);
  });

  it("is read through a link that leads to it, as the next start reads it", async () => {
    bench.keep({ writablePaths: [cache] });
    const moved = join(root, "record.json");
    renameSync(bench.fileOf(cache), moved);
    symlinkSync(moved, bench.fileOf(cache));
    expect(await bench.look({ writablePaths: [cache] })).toEqual([
      tellAllRight("1 folder was looked at, and it leads where it should."),
    ]);
  });

  it("is wrong also for the folder of the workspaces when the isolation could not be read", async () => {
    bench.keep({});
    const workspaces = join(dataDir, "workspaces");
    writeFileSync(bench.fileOf(workspaces), "");
    expect(await bench.lookWith({ projects: [] })).toEqual([
      notRead(workspaces, "it does not hold the place of that path."),
    ]);
  });

  it("leaves each workspace judged by what is there when it is of the folder of the workspaces", async () => {
    bench.keep({});
    writeFileSync(bench.fileOf(join(dataDir, "workspaces")), "");
    bench.makeWorkspace("stream-1");
    const linked = bench.makeWorkspace("stream-2");
    putLinkInPlaceOf(linked, elsewhere);
    expect(await bench.look({})).toMatchObject([
      { status: "wrong", where: bench.fileOf(join(dataDir, "workspaces")) },
      { status: "wrong", where: linked },
    ]);
  });

  it("is wrong also for the repository of a project that lies in a folder opened to write", async () => {
    bench.keep({});
    const repository = join(dataDir, "workspaces", "shop.git");
    writeFileSync(bench.fileOf(repository), "");
    const shop = ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository });
    expect(await bench.lookWith({ projects: [shop] })).toEqual([
      notRead(repository, "it does not hold the place of that path."),
    ]);
  });
});
