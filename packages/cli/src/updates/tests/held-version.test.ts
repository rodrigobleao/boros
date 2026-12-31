import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitIdSchema } from "@boros/kernel";
import { SCHEMA_VERSION } from "@boros/store-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findTrialThatHoldsVersion } from "../held-version.ts";

const RUNNING = CommitIdSchema.parse("b".repeat(40));
const OTHER = CommitIdSchema.parse("c".repeat(40));
const AS_WRITTEN = `{"folder":"/opt/boros","left":"${"a".repeat(40)}","taken":"${RUNNING}","limits":{"proveWithinMinutes":15,"maxEndsBeforeProof":2},"tablesOfLeft":1,"judgeBegan":true,"timesStarted":1}`;

let dataDir: string;
let file: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-held-version-"));
  file = join(dataDir, "update-trial.json");
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

function writeTrialWith(change: object): void {
  writeFileSync(file, JSON.stringify({ ...JSON.parse(AS_WRITTEN), ...change }));
}

const isHeld = () => findTrialThatHoldsVersion(RUNNING, dataDir) !== undefined;

describe("the trial that holds a version", () => {
  it("is its own, with a judge that began and older tables, as another version writes it", () => {
    writeFileSync(file, AS_WRITTEN);

    expect(findTrialThatHoldsVersion(RUNNING, dataDir)).toEqual(JSON.parse(AS_WRITTEN));
  });

  it("holds it also once the verdict is to give it up, and when its start was taken back", () => {
    writeTrialWith({ timesStarted: 0, givenUp: { why: "It did not prove itself." } });

    expect(isHeld()).toBe(true);
  });

  it.each([
    [SCHEMA_VERSION - 1, true],
    [SCHEMA_VERSION, false],
    [SCHEMA_VERSION + 1, false],
  ])("when the version left reads tables at %i answers %s", (tablesOfLeft, held) => {
    writeTrialWith({ tablesOfLeft });

    expect(isHeld()).toBe(held);
  });

  it.each<[string, object]>([
    ["is of another commit", { taken: OTHER }],
    ["no judge began", { judgeBegan: undefined }],
    ["names no tables, as one of an older boros", { tablesOfLeft: undefined }],
    ["does not read as a trial", { folder: "" }],
  ])("is none when the trial that is open %s", (_what, change) => {
    writeTrialWith(change);

    expect(isHeld()).toBe(false);
  });

  it("is none when no trial is open, and for a boros that does not know its commit", () => {
    expect(isHeld()).toBe(false);
    writeFileSync(file, AS_WRITTEN);
    expect(findTrialThatHoldsVersion(undefined, dataDir)).toBeUndefined();
  });

  it("is not taken for none when the system does not let the file be read", () => {
    mkdirSync(file);

    expect(isHeld).toThrow(
      expect.objectContaining({
        message: expect.stringMatching(
          `^Whether this version is on trial cannot be read in the data folder ${dataDir}: EISDIR`,
        ),
        cause: expect.objectContaining({ code: "EISDIR" }),
      }),
    );
  });
});
