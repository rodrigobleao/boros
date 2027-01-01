import { mkdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "@boros/application";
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

function pathRefused(opened: string, where: string, said: string): Finding {
  return {
    name: OPENED_FOLDERS,
    where,
    status: "wrong",
    seen: `${opened} no longer leads where it did when boros first saw it: no command that opens it will start.`,
    said,
    advice:
      "Put the folder back where it was, or, if you moved it, name its real path in the policy, or remove the file that keeps its place to keep the old name, and start boros again.",
  };
}

const TO_WRITE = "A folder that the policy opens to write";
const TO_READ =
  "A path that the policy opens to read, and that goes through a folder that commands may write,";

const refusalOf = (named: string, place: string, record: string) =>
  `${named}: put the folder back at ${place}, or, if you moved it, name its real path in the policy, or remove ${record} to keep the old name, and start boros again. It no longer leads there, as it did when boros first saw that name, so no command is started.`;

describe("a look at the folders opened to write", () => {
  it("names itself", () => {
    expect(bench.part.about).toBe(OPENED_FOLDERS);
  });

  it("is absent when the policy opens nothing and no stream has a workspace", async () => {
    expect(await bench.look({ readablePaths: [elsewhere] })).toEqual([
      {
        name: OPENED_FOLDERS,
        status: "absent",
        seen: "The policy opens no folder to write, and no stream has a workspace here.",
      },
    ]);
  });

  it("says once how many folders it looked at when each leads where it should", async () => {
    const isolation = { writablePaths: ["~/cache"], readablePaths: [join(cache, "tools"), elsewhere] };
    bench.keep(isolation);
    expect(await bench.look({ writablePaths: [cache] })).toEqual([
      tellAllRight("1 folder was looked at, and it leads where it should."),
    ]);
    bench.makeWorkspace("stream-1");
    expect(await bench.look(isolation)).toEqual([
      tellAllRight("3 folders were looked at, and each leads where it should."),
    ]);
  });

  it("counts a path once that the policy opens to write and to read, or names twice", async () => {
    const isolation = { writablePaths: [cache, "~/cache"], readablePaths: [cache] };
    bench.keep(isolation);
    expect(await bench.look(isolation)).toEqual([
      tellAllRight("1 folder was looked at, and it leads where it should."),
    ]);
  });

  it("finds wrong a folder that became a link, by the words of a refused command", async () => {
    bench.keep({ writablePaths: ["~/cache"] });
    putLinkInPlaceOf(cache, elsewhere);
    expect(await bench.look({ writablePaths: ["~/cache"] })).toEqual([
      pathRefused(
        TO_WRITE,
        cache,
        `It leads to ${elsewhere} now.\n${refusalOf("~/cache", cache, bench.fileOf(cache))}`,
      ),
    ]);
  });

  it("finds wrong a link that is now a folder, and one that leads to another place", async () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    bench.keep({ writablePaths: [link] });
    putLinkInPlaceOf(link, elsewhere);
    const refusal = refusalOf(link, cache, bench.fileOf(link));
    expect(await bench.look({ writablePaths: [link] })).toEqual([
      pathRefused(TO_WRITE, link, `It leads to ${elsewhere} now.\n${refusal}`),
    ]);
    unlinkSync(link);
    mkdirSync(link);
    expect(await bench.look({ writablePaths: [link] })).toEqual([pathRefused(TO_WRITE, link, refusal)]);
  });

  it("finds wrong a path to read that goes through such a folder, and looks at no other", async () => {
    const [tools, beside] = [join(cache, "tools"), join(home, "beside")];
    for (const made of [tools, beside]) mkdirSync(made);
    const isolation = { writablePaths: [cache], readablePaths: [tools, beside] };
    bench.keep(isolation);
    putLinkInPlaceOf(tools, elsewhere);
    putLinkInPlaceOf(beside, elsewhere);
    expect(await bench.look(isolation)).toEqual([
      pathRefused(
        TO_READ,
        tools,
        `It leads to ${elsewhere} now.\n${refusalOf(tools, tools, bench.fileOf(tools))}`,
      ),
    ]);
  });

  it("reads a relative name from the workspaces too, as a command does", async () => {
    const shared = join(dataDir, "workspaces", "shared");
    mkdirSync(shared, { recursive: true });
    bench.keep({ writablePaths: ["../shared"] });
    putLinkInPlaceOf(shared, elsewhere);
    const wrong = (await bench.look({ writablePaths: ["../shared"] })).filter(
      ({ status }) => status === "wrong",
    );
    expect(wrong.map(({ where, seen }) => [where, seen.slice(0, TO_WRITE.length)])).toContainEqual([
      shared,
      TO_WRITE,
    ]);
  });

  it("finds wrong a folder that had no place to be told, before the first start and after it", async () => {
    const circle = join(home, "circle");
    symlinkSync(circle, circle);
    const untold = {
      name: OPENED_FOLDERS,
      where: circle,
      status: "wrong",
      seen: "Where a folder that the policy opens to write leads could not be told: no command that opens it will start.",
    };
    expect(await bench.look({ writablePaths: [circle] })).toEqual([
      {
        ...untold,
        said: `${circle}: put the folder back, or name its real path in the policy and start boros again. Where it leads could not be told when boros started, so no command is started.`,
        advice: "Put the folder back, or name its real path in the policy and start boros again.",
      },
    ]);
    bench.keep({ writablePaths: [circle] });
    expect(await bench.look({ writablePaths: [circle] })).toMatchObject([
      {
        ...untold,
        advice:
          "Put the folder back and remove the file that keeps its place, or name its real path in the policy, and start boros again.",
      },
    ]);
  });

  it("warns of a folder that leads where it did and is itself a link", async () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    bench.keep({ writablePaths: [link] });
    expect(await bench.look({ writablePaths: [link] })).toEqual([
      {
        name: OPENED_FOLDERS,
        where: link,
        status: "warn",
        seen: "A folder that the policy opens to write leads where it did when boros first saw it, but is itself a link.",
        said: `It leads to ${cache} now.`,
        advice:
          "Name its real path in the policy and start boros again: once that link leads elsewhere, no command that opens it will start.",
      },
    ]);
  });

  it("does not warn of a link further up", async () => {
    const above = join(root, "above");
    symlinkSync(home, above);
    bench.keep({ writablePaths: [join(above, "cache")] });
    expect(await bench.look({ writablePaths: [join(above, "cache")] })).toEqual([
      tellAllRight("1 folder was looked at, and it leads where it should."),
    ]);
  });

  it("finds no fault in a folder that is not there yet, or not there any more", async () => {
    const isolation = { writablePaths: [cache, join(home, "to-come", "deep")] };
    bench.keep(isolation);
    rmSync(cache, { recursive: true });
    expect(await bench.look(isolation)).toEqual([
      tellAllRight("2 folders were looked at, and each leads where it should."),
    ]);
  });

  it("says which folders boros will take at its first start, and finds no fault in them", async () => {
    const link = join(home, "link");
    symlinkSync(elsewhere, link);
    expect(await bench.look({ writablePaths: [cache] })).toEqual([
      {
        ...tellAllRight(
          "1 folder was looked at, and it leads where it should. Of 1 folder looked at, 1 has no place on record yet: at its first start boros takes the folder that it leads to.",
        ),
        said: cache,
      },
    ]);
    expect(await bench.look({ writablePaths: [cache, link] })).toEqual([
      {
        ...tellAllRight(
          "2 folders were looked at, and each leads where it should. Of 2 folders looked at, 2 have no place on record yet: at its first start boros takes the folder that each leads to.",
        ),
        said: `${cache}\n${link}, which leads to ${elsewhere}`,
      },
    ]);
  });

  it("says a name that is new beside a folder that changed, after what is wrong", async () => {
    bench.keep({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, elsewhere);
    const found = await bench.look({ writablePaths: [join(home, "new"), cache] });
    expect(found).toMatchObject([{ status: "wrong", where: cache }, { status: "ok" }]);
    expect(found[1]).toEqual({
      ...tellAllRight(
        "Of 2 folders looked at, 1 has no place on record yet: at its first start boros takes the folder that it leads to.",
      ),
      said: join(home, "new"),
    });
  });

  it("shows where a link leads without what would command a terminal", async () => {
    bench.keep({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, join(home, "\u001b[2Jred"));
    const [found] = await bench.look({ writablePaths: [cache] });
    expect(found?.said?.split("\n")[0]).toBe(`It leads to ${join(home, "red")} now.`);
  });
});
