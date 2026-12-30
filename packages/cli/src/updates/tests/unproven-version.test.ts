import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitIdSchema, InstantSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetUnprovenVersion, keepUnprovenVersion, readUnprovenVersion } from "../unproven-version.ts";

const COMMIT = "b".repeat(40);
const WRITTEN = {
  commit: COMMIT,
  why: "No pass.",
  whyNotPutBack: "The previous version is missing.",
  since: 5_000,
};
const UNPROVEN = {
  ...WRITTEN,
  commit: CommitIdSchema.parse(COMMIT),
  since: InstantSchema.parse(5_000),
};

let dataDir: string;
let file: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-unproven-"));
  file = join(dataDir, "unproven-version.json");
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("the mark of a version that did not prove itself", () => {
  it("is one file of the data folder, which only its owner reads, with this text", () => {
    keepUnprovenVersion(dataDir, UNPROVEN);

    expect(readdirSync(dataDir)).toEqual(["unproven-version.json"]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toBe(
      `{"commit":"${COMMIT}","why":"No pass.","whyNotPutBack":"The previous version is missing.","since":5000}`,
    );
  });

  it("is read as it was kept, and is none before that and once forgotten, also twice", () => {
    expect(readUnprovenVersion(dataDir)).toEqual({ kind: "none" });
    keepUnprovenVersion(dataDir, UNPROVEN);
    expect(readUnprovenVersion(dataDir)).toEqual({ kind: "kept", unproven: UNPROVEN });
    forgetUnprovenVersion(dataDir);
    forgetUnprovenVersion(dataDir);
    expect(readUnprovenVersion(dataDir)).toEqual({ kind: "none" });
  });

  it.each<[string, string]>([
    ["is half of one", JSON.stringify(WRITTEN).slice(0, 60)],
    ["names no commit", JSON.stringify({ ...WRITTEN, commit: "main" })],
    ["does not say why", JSON.stringify({ ...WRITTEN, why: undefined })],
    ["does not say why it stays", JSON.stringify({ ...WRITTEN, whyNotPutBack: undefined })],
    ["does not say since when", JSON.stringify({ ...WRITTEN, since: "today" })],
  ])("is told apart from none when it %s", (_what, text) => {
    writeFileSync(file, text);

    expect(readUnprovenVersion(dataDir)).toEqual({
      kind: "unreadable",
      why: `The file ${file} names no version that did not prove itself.`,
    });
  });

  it("is told apart from none when the system cannot read it", () => {
    mkdirSync(file);

    const read = readUnprovenVersion(dataDir);

    if (read.kind !== "unreadable") throw new Error(`It was read as ${read.kind}.`);
    expect(read.why.startsWith(`The file ${file} cannot be read: EISDIR`)).toBe(true);
  });
});
