import { existsSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { MAX_FINDINGS_OF_A_PART, publicOf } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readEverythingIn } from "../../testing/everything-in.ts";
import { putLinkInPlaceOf } from "../../testing/known-places-bench.ts";
import { makeOpenedFoldersBench, OPENED_FOLDERS } from "../../testing/opened-folders-bench.ts";

let bench: ReturnType<typeof makeOpenedFoldersBench>;
let home: string;
let dataDir: string;
let cache: string;
let elsewhere: string;
beforeEach(() => {
  bench = makeOpenedFoldersBench();
  ({ home, dataDir, cache, elsewhere } = bench);
});
afterEach(() => bench.remove());

const TO_WRITE = "A folder that the policy opens to write";

describe("what a look at the opened folders leaves", () => {
  it("is nothing on a machine where boros never started", async () => {
    await bench.look({ writablePaths: [cache, join(home, "to-come")] });
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(join(home, "to-come"))).toBe(false);
  });

  it("is the data folder as it was, with no place written for a name that is new", async () => {
    bench.keep({ writablePaths: [cache] });
    const before = readEverythingIn(dataDir);
    await bench.look({ writablePaths: [cache, elsewhere], readablePaths: [join(cache, "tools")] });
    expect(readEverythingIn(dataDir)).toEqual(before);
    expect(existsSync(join(dataDir, "workspaces"))).toBe(false);
  });
});

describe("what of a changed folder leaves the machine", () => {
  it("is which kind of folder it is and what to do, with no path in it", async () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    const isolation = { writablePaths: [elsewhere, link], readablePaths: [join(elsewhere, "tools")] };
    bench.keep(isolation);
    putLinkInPlaceOf(elsewhere, cache);
    putLinkInPlaceOf(bench.makeWorkspace("stream-1"), cache);
    writeFileSync(bench.fileOf(join(dataDir, "evidence")), "");
    const sent = (
      await bench.look({ ...isolation, writablePaths: [...isolation.writablePaths, "~/new"] })
    ).map(publicOf);
    expect(sent.map(({ status }) => status)).toEqual(["wrong", "wrong", "wrong", "wrong", "warn", "ok"]);
    expect(sent[1]).toEqual({
      name: OPENED_FOLDERS,
      status: "wrong",
      seen: `${TO_WRITE} no longer leads where it did when boros first saw it: no command that opens it will start.`,
      advice:
        "Put the folder back where it was, or, if you moved it, name its real path in the policy, or remove the file that keeps its place to keep the old name, and start boros again.",
    });
    for (const told of sent) for (const text of Object.values(told)) expect(text).not.toMatch(/[~/]/);
  });
});

describe("more findings than a part may give", () => {
  const linkWorkspaces = (count: number) => {
    for (let n = 1; n <= count; n++) putLinkInPlaceOf(bench.makeWorkspace(`s-${1_000 + n}`), elsewhere);
  };

  it("are told whole up to the most that a part may give", async () => {
    linkWorkspaces(MAX_FINDINGS_OF_A_PART);
    const found = await bench.look({});
    expect(found).toHaveLength(MAX_FINDINGS_OF_A_PART);
    expect(basename(found.at(-1)?.where ?? "")).toBe(`s-${1_000 + MAX_FINDINGS_OF_A_PART}`);
  });

  it("end with one that says how many are left out, which is wrong when one of them is", async () => {
    linkWorkspaces(MAX_FINDINGS_OF_A_PART + 1);
    const found = await bench.look({});
    expect(found).toHaveLength(MAX_FINDINGS_OF_A_PART);
    expect(basename(found.at(-2)?.where ?? "")).toBe(`s-${1_000 + MAX_FINDINGS_OF_A_PART - 1}`);
    expect(found.at(-1)).toEqual({
      name: OPENED_FOLDERS,
      status: "wrong",
      seen: "2 more findings about the folders opened to write are left out here.",
      advice: "Do what the findings before this one say, then look again: it shows the next ones.",
    });
  });

  it("end with one that is wrong when what is left out is both wrong and a warning", async () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    bench.keep({ writablePaths: [link] });
    linkWorkspaces(MAX_FINDINGS_OF_A_PART);
    const found = await bench.look({ writablePaths: [link] });
    expect(found).toHaveLength(MAX_FINDINGS_OF_A_PART);
    expect(found.at(-1)).toMatchObject({
      status: "wrong",
      seen: "2 more findings about the folders opened to write are left out here.",
    });
  });

  it("leave out the warnings first, and say then no more than a warning", async () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    bench.keep({ writablePaths: [link] });
    linkWorkspaces(MAX_FINDINGS_OF_A_PART - 1);
    const found = await bench.look({ writablePaths: [link, join(home, "new")] });
    expect(found).toHaveLength(MAX_FINDINGS_OF_A_PART);
    expect(found.slice(0, -1).every(({ status }) => status === "wrong")).toBe(true);
    expect(found.at(-1)).toMatchObject({
      status: "warn",
      seen: "2 more findings about the folders opened to write are left out here.",
    });
  });
});
