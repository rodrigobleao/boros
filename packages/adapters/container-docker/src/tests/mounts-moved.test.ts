import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PathLeadsElsewhere, runCommand } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replaceByLinkTo } from "../testing/changed-folders.ts";
import { type Harness, harness } from "../testing/harness.ts";

const FOLDER_REFUSED =
  ": take away what is there and put the folder back. boros made a real folder there and a command may write in it, but what is there now is no folder or leads elsewhere, so no command is started.";
const FILE_REFUSED =
  ": take away what is there and start the work again, and boros writes the file anew. boros made a real file there, but what is there now is no file or leads elsewhere, so no command is started.";

let bench: Harness;
let patch: string;
let elsewhere: string;
beforeEach(() => {
  bench = harness();
  patch = join(bench.root, "tree.patch");
  elsewhere = join(bench.root, "elsewhere");
  writeFileSync(patch, "+12\n");
  mkdirSync(elsewhere);
});
afterEach(() => bench.remove());

const holdNext = () => bench.holdScript("true", { patch }, bench.newFolder());

describe("what a container is to be given of the machine", () => {
  it("starts no container once the folder of files is a link, which is named with what to do", () => {
    const held = holdNext();
    expect(held.makeFolderReady).not.toThrow();
    replaceByLinkTo(elsewhere, bench.tree);
    const refusal = new PathLeadsElsewhere(`${bench.tree}${FOLDER_REFUSED}`);
    expect(held.makeFolderReady).toThrow(refusal);
    expect(holdNext().makeFolderReady).toThrow(refusal);
  });

  it("starts no container once the patch is a link, which is named with what to do", () => {
    const held = holdNext();
    replaceByLinkTo(bench.secret, patch);
    const refusal = new PathLeadsElsewhere(`${patch}${FILE_REFUSED}`);
    expect(held.makeFolderReady).toThrow(refusal);
    expect(holdNext().makeFolderReady).toThrow(refusal);
  });

  it("starts no container once a folder above either of them leads elsewhere in the same round", () => {
    const above = join(bench.root, "exports");
    const copied = { tree: join(above, "stream-1"), patch: join(above, "stream-1.patch") };
    mkdirSync(copied.tree, { recursive: true });
    writeFileSync(copied.patch, "+12\n");
    const ofTree = bench.holdScript("true", { tree: copied.tree }, bench.newFolder());
    const ofPatch = bench.holdScript("true", { patch: copied.patch }, bench.newFolder());
    renameSync(above, join(bench.root, "moved"));
    replaceByLinkTo(join(bench.root, "moved"), above);
    expect(ofTree.makeFolderReady).toThrow(`${copied.tree}${FOLDER_REFUSED}`);
    expect(ofPatch.makeFolderReady).toThrow(`${copied.patch}${FILE_REFUSED}`);
  });

  it("is given by the name it has when the data folder is itself reached through a link", () => {
    const link = join(bench.root, "data");
    replaceByLinkTo(bench.root, link);
    const through = { tree: join(link, "tree"), patch: join(link, "tree.patch") };
    expect(bench.holdScript("true", through, bench.newFolder()).makeFolderReady).not.toThrow();
  });

  it("is refused before anything of the job starts", async () => {
    const dir = bench.newFolder();
    const held = bench.holdScript("true", { patch }, dir);
    replaceByLinkTo(elsewhere, bench.tree);
    await expect(runCommand(dir, held, 50)).rejects.toThrow(`${bench.tree}: `);
    unlinkSync(bench.tree);
    mkdirSync(bench.tree);
    expect(held.makeFolderReady).not.toThrow();
  });

  it("is not looked at for a command that ended, which gives its answer", async () => {
    const dir = bench.newFolder();
    replaceByLinkTo(elsewhere, bench.tree);
    const held = bench.holdScript("true", { patch }, dir);
    writeFileSync(join(dir, "result.json"), JSON.stringify({ exitCode: 3, timedOut: false }));
    expect(await runCommand(dir, held, 50)).toEqual({ exitCode: 3, timedOut: false });
  });
});
