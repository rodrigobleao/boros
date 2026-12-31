import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeKnownPlacesBench, putLinkInPlaceOf } from "../../testing/known-places-bench.ts";

const { beforeDraftIsWritten } = vi.hoisted(() => ({
  beforeDraftIsWritten: { act: (_draft: string): unknown => undefined },
}));

vi.mock("@boros/jobs", async (actual) => {
  const jobs = await actual<typeof import("@boros/jobs")>();
  return {
    ...jobs,
    writeWhole: (path: string, value: unknown) => {
      beforeDraftIsWritten.act(path);
      jobs.writeWhole(path, value);
    },
  };
});

let bench: ReturnType<typeof makeKnownPlacesBench>;
let root: string;
let home: string;
let dataDir: string;
let cache: string;
let elsewhere: string;
let keys: string;
beforeEach(() => {
  bench = makeKnownPlacesBench();
  ({ root, home, dataDir, cache, elsewhere, keys } = bench);
  beforeDraftIsWritten.act = () => {};
});
afterEach(() => bench.remove());

describe("the record of the places", () => {
  it("is made at the first start, a file for each folder opened to write, private to its owner", () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    expect(bench.placesKept({ writablePaths: ["~/link"] })).toEqual({
      ...bench.foldersOfBoros,
      [link]: cache,
    });

    expect(readdirSync(bench.records).sort()).toEqual(
      [link, join(dataDir, "workspaces"), join(dataDir, "evidence")]
        .map((name) => bench.fileOf(name).slice(bench.records.length + 1))
        .sort(),
    );
    expect(JSON.parse(readFileSync(bench.fileOf(link), "utf8"))).toEqual({ name: link, place: cache });
    expect([dataDir, bench.records].map((made) => statSync(made).mode & 0o777)).toEqual([0o700, 0o700]);
  });

  it("tells for each name the file that keeps it", () => {
    expect(bench.keep({ writablePaths: [cache] })).toMatchObject({
      kind: "known",
      recordOfPlaces: { [cache]: bench.fileOf(cache) },
    });
  });

  it("holds each path to read, denied or protected, and each repository, that goes through such a folder, and no other", () => {
    const far = join(root, "far");
    symlinkSync(far, join(cache, "way"));
    for (const name of ["tools", "secret", "kept", "shop.git"])
      symlinkSync(join(cache, "way", name), join(home, name));
    const isolation = {
      writablePaths: [cache],
      readablePaths: [elsewhere, "~/tools/bin"],
      deniedReadPaths: [join(home, "secret"), join(home, "private")],
      protectedPaths: [join(home, "kept")],
    };
    expect(
      bench.placesKept(isolation, { repositories: [join(home, "shop.git"), join(home, "blog.git")] }),
    ).toEqual({
      ...bench.foldersOfBoros,
      [cache]: cache,
      [join(home, "tools", "bin")]: join(far, "tools", "bin"),
      [join(home, "secret")]: join(far, "secret"),
      [join(home, "kept")]: join(far, "kept"),
      [join(home, "shop.git")]: join(far, "shop.git"),
    });
  });

  it("holds the home when a link leads to it through such a folder", () => {
    const [writable, homeByLink] = [join(root, "writable"), join(root, "ana")];
    mkdirSync(writable);
    symlinkSync(home, join(writable, "way"));
    symlinkSync(join(writable, "way"), homeByLink);
    const places = bench.placesKept({ writablePaths: [writable] }, { homeOfMachine: homeByLink });
    expect(places[homeByLink]).toBe(home);
  });

  it("gets a new path to read by the known place of a folder, and by its name once that leads elsewhere", () => {
    const link = join(home, "link");
    symlinkSync(cache, link);
    bench.placesKept({ writablePaths: [link] });
    const [byPlace, byName] = [join(cache, "tools"), join(link, "tools")];
    expect(bench.placesKept({ writablePaths: [link], readablePaths: [byPlace] })[byPlace]).toBe(byPlace);
    putLinkInPlaceOf(link, elsewhere);
    expect(bench.placesKept({ writablePaths: [link], readablePaths: [byName] })[byName]).toBe(byPlace);
  });

  it("makes the missing folders above a data folder as any other folder, not private", () => {
    const deep = makeKnownPlacesBench(join("above", "data"));
    try {
      deep.placesKept({});
      const [above, plain] = [join(deep.root, "above"), join(deep.root, "plain")];
      mkdirSync(plain);
      expect(statSync(above).mode).toBe(statSync(plain).mode);
      expect(statSync(deep.dataDir).mode & 0o777).toBe(0o700);
    } finally {
      deep.remove();
    }
  });

  it("is found again by the next boros, whatever each name leads to by then, and is not changed", () => {
    symlinkSync(join(cache, "tools"), join(home, "tools"));
    const isolation = { writablePaths: [cache], readablePaths: [join(home, "tools")] };
    const first = bench.placesKept(isolation);
    const written = readFileSync(bench.fileOf(cache), "utf8");
    putLinkInPlaceOf(cache, elsewhere);
    putLinkInPlaceOf(join(home, "tools"), elsewhere);
    expect(bench.placesKept(isolation)).toEqual(first);
    expect(readFileSync(bench.fileOf(cache), "utf8")).toBe(written);
    expect(first[join(home, "tools")]).toBe(join(cache, "tools"));
  });

  it("gets a name that is new in the policy, as it is found, and keeps the others", () => {
    bench.placesKept({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, elsewhere);
    const link = join(home, "link");
    symlinkSync(elsewhere, link);
    expect(bench.placesKept({ writablePaths: [cache, link] })).toEqual({
      ...bench.foldersOfBoros,
      [cache]: cache,
      [link]: elsewhere,
    });
  });

  it("gets a new name below a folder that has changed as it was before the change", () => {
    bench.placesKept({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, elsewhere);
    const below = join(cache, "store");
    expect(bench.placesKept({ writablePaths: [cache, below] })[below]).toBe(below);
  });

  it("gets a new name that is a link below a folder that has not changed by where the link leads", () => {
    bench.placesKept({ writablePaths: [cache] });
    const below = join(cache, "store");
    symlinkSync(elsewhere, below);
    expect(bench.placesKept({ writablePaths: [cache, below] })[below]).toBe(elsewhere);
  });

  it("gets a new name below a path that had no place, which has none either", () => {
    const circle = join(home, "circle");
    symlinkSync(circle, circle);
    bench.placesKept({ writablePaths: [circle] });
    const below = join(circle, "store");
    expect(bench.placesKept({ writablePaths: [circle, below] })[below]).toBeNull();
  });

  it("keeps that a path had no place, which a later folder there does not change", () => {
    const circle = join(home, "circle");
    symlinkSync(circle, circle);
    expect(bench.placesKept({ writablePaths: [circle] })[circle]).toBeNull();
    rmSync(circle);
    mkdirSync(circle);
    expect(bench.placesKept({ writablePaths: [circle] })[circle]).toBeNull();
  });

  it("is read past a key that only a newer boros knows, so that one that is put back can work", () => {
    bench.placesKept({ writablePaths: [cache] });
    writeFileSync(bench.fileOf(cache), JSON.stringify({ name: cache, place: elsewhere, since: 1 }));
    expect(bench.placesKept({ writablePaths: [cache] })[cache]).toBe(elsewhere);
  });

  it("learns a name anew once the owner removed its file", () => {
    bench.placesKept({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, elsewhere);
    rmSync(bench.fileOf(cache));
    expect(bench.placesKept({ writablePaths: [cache] })[cache]).toBe(elsewhere);
  });
});

describe("a record that two processes write at the same time", () => {
  function letOtherBorosWriteFirst(place: string): void {
    beforeDraftIsWritten.act = (draft) => {
      if (draft.startsWith(bench.fileOf(cache)))
        writeFileSync(bench.fileOf(cache), JSON.stringify({ name: cache, place }));
    };
  }

  it("are those of the other boros when it writes a name first, and are judged again", () => {
    letOtherBorosWriteFirst(elsewhere);
    expect(bench.placesKept({ writablePaths: [cache] })).toEqual({
      ...bench.foldersOfBoros,
      [cache]: elsewhere,
    });
    expect(readdirSync(bench.records)).toHaveLength(3);

    rmSync(bench.fileOf(cache));
    letOtherBorosWriteFirst(keys);
    expect(() => bench.placesKept({ writablePaths: [cache] })).toThrow(
      `${cache} cannot be opened to write: where links lead, it is, holds or lies in ${keys}, which no run may read.`,
    );
  });

  it("is written aside by each process under a name of its own", () => {
    const drafts: string[] = [];
    beforeDraftIsWritten.act = (draft) => drafts.push(draft);
    bench.placesKept({ writablePaths: [cache] });
    expect(drafts).toContain(`${bench.fileOf(cache)}.${process.pid}`);
  });

  it("holds nothing of a boros that died before its file was whole", () => {
    mkdirSync(bench.records, { recursive: true });
    for (const left of [`${bench.fileOf(cache)}.4000001`, `${bench.fileOf(cache)}.4000001.4000001.tmp`])
      writeFileSync(left, `{"name":"${cache}","pla`);
    expect(bench.placesKept({ writablePaths: [cache] })[cache]).toBe(cache);
  });
});
