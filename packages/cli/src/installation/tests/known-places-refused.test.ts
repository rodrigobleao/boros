import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeKnownPlacesBench, putLinkInPlaceOf } from "../../testing/known-places-bench.ts";

const mayBeRefused = process.getuid?.() !== 0;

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
});
afterEach(() => bench.remove());

function whyUnusable(): string {
  const kept = bench.keep({ writablePaths: [cache] });
  return kept.kind === "unusable" ? kept.why : "the record could be used";
}

describe("a record that cannot be used", () => {
  const unreadable = (name: string, why: string) =>
    `${bench.fileOf(name)}: mend this file, or see that ${name} leads where it should and remove the file, and start boros again. It keeps where that path led when boros first saw it, and it cannot be read, so no command is started: ${why}`;

  it.each([
    ["cut in the middle", () => `{"name":"${cache}","pla`],
    ["empty", () => ""],
    ["of another name", () => JSON.stringify({ name: elsewhere, place: elsewhere })],
    ["with a place that is not whole", () => JSON.stringify({ name: cache, place: "cache" })],
  ])("is told by its file when it is %s, and is left as it is", (_how, written) => {
    bench.placesKept({ writablePaths: [cache] });
    writeFileSync(bench.fileOf(cache), written());
    expect(whyUnusable()).toBe(unreadable(cache, "it does not hold the place of that path."));
    expect(readFileSync(bench.fileOf(cache), "utf8")).toBe(written());
  });

  it.runIf(mayBeRefused)("is told by its file when boros may not read it", () => {
    bench.placesKept({ writablePaths: [cache] });
    chmodSync(bench.fileOf(cache), 0o000);
    expect(whyUnusable()).toBe(unreadable(cache, `EACCES: permission denied, open '${bench.fileOf(cache)}'`));
  });

  it("is told by its file when a link that leads nowhere is there, and nothing is written through it", () => {
    mkdirSync(bench.records, { recursive: true });
    symlinkSync(join(root, "nowhere"), bench.fileOf(cache));
    expect(whyUnusable()).toBe(unreadable(cache, "what is there is no file."));
    expect(existsSync(join(root, "nowhere"))).toBe(false);
  });

  it.runIf(mayBeRefused)("is told by the file that could not be written, and what boros needs for it", () => {
    mkdirSync(bench.records, { recursive: true });
    chmodSync(bench.records, 0o500);
    const file = bench.fileOf(join(dataDir, "workspaces"));
    const why = whyUnusable();
    expect(why).toContain(
      `${file}: let boros write this file and start boros again. It is to keep where ${join(dataDir, "workspaces")} leads before any command runs, and it could not be written, so no command is started: EACCES`,
    );
  });

  it("stops no reading of the policy, which is judged by its names", () => {
    bench.placesKept({ writablePaths: [cache] });
    writeFileSync(bench.fileOf(cache), "");
    putLinkInPlaceOf(cache, keys);
    expect(whyUnusable()).toContain(bench.fileOf(cache));
    expect(() => bench.keep({ writablePaths: [keys] })).toThrow("no run may read");
    putLinkInPlaceOf(cache, elsewhere);
    expect(bench.lookWithoutWriting({ writablePaths: [cache] }).writablePaths).toEqual([cache]);
  });
});

describe("a folder opened to write whose links lead to what is closed", () => {
  const refusal = (path: string, why: string) =>
    `${path} cannot be opened to write: where links lead, it is, ${why}.`;

  it("is refused by its name in the policy, and its place is not written", () => {
    putLinkInPlaceOf(cache, keys);
    expect(() => bench.keep({ writablePaths: ["~/cache"] })).toThrow(
      refusal("~/cache", `holds or lies in ${keys}, which no run may read`),
    );
    expect(existsSync(dataDir)).toBe(false);
    putLinkInPlaceOf(cache, root);
    expect(() => bench.keep({ writablePaths: ["~/cache"] })).toThrow(
      refusal("~/cache", `or holds, the home of the user, ${home}`),
    );
  });

  it("is refused too when it is the closed path that a link leads to it", () => {
    const store = join(root, "store.git");
    symlinkSync(cache, store);
    expect(() => bench.keep({ writablePaths: [cache] }, { repositories: [store] })).toThrow(
      refusal(cache, `holds or lies in ${store}, which no run may write`),
    );
  });

  it("is refused when it lies in what a closed path leads to, though no way goes through the folder", () => {
    const [kept, deep] = [join(home, "kept"), join(elsewhere, "deep")];
    symlinkSync(elsewhere, kept);
    expect(() => bench.keep({ writablePaths: [deep], protectedPaths: [kept] })).toThrow(
      refusal(deep, `holds or lies in ${kept}, which no run may write`),
    );
  });

  it("is judged below a folder that has changed by where it led before the change", () => {
    bench.placesKept({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, home);
    const isolation = { writablePaths: [cache, join(cache, ".ssh")] };
    expect(bench.lookWithoutWriting(isolation).writablePaths).toEqual(isolation.writablePaths);
    expect(bench.placesKept(isolation)[join(cache, ".ssh")]).toBe(join(cache, ".ssh"));
  });

  it("is judged by its known place, and not by where a command made it lead", () => {
    bench.placesKept({ writablePaths: [cache] });
    putLinkInPlaceOf(cache, keys);
    expect(bench.placesKept({ writablePaths: [cache] })[cache]).toBe(cache);
    const looked = () => bench.lookWithoutWriting({ writablePaths: [cache] });
    expect(looked().writablePaths).toEqual([cache]);
    rmSync(bench.fileOf(cache));
    expect(looked).toThrow(refusal(cache, `holds or lies in ${keys}, which no run may read`));
    expect(existsSync(bench.fileOf(cache))).toBe(false);
  });

  it("is never the record itself, a folder that holds it or a file of it", () => {
    renameSync(elsewhere, dataDir);
    for (const path of [bench.records, bench.fileOf(cache)])
      expect(() => bench.keep({ writablePaths: [path] })).toThrow(
        `${path} cannot be opened to write: it is, holds or lies in ${bench.records}, which no run may write.`,
      );
    expect(() => bench.keep({ writablePaths: [dirname(bench.records)] })).toThrow(
      "cannot be opened to write",
    );
  });
});
