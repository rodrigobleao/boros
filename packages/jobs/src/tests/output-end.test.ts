import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readEndOfOutput } from "../output-end.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-output-end-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the end of an output", () => {
  const output = () => join(root, "output.log");

  it("is nothing when the file is shorter than it was as the start began", () => {
    writeFileSync(output(), "cut");
    expect(readEndOfOutput(output(), 10)).toBe("");
  });

  it("begins at the first byte that is not inside a character, whether it is text or not", () => {
    writeFileSync(output(), Buffer.from([0x80, 0xbf, 0xc0, 0x41]));
    expect(readEndOfOutput(output(), 0)).toBe("\ufffdA");
  });
});
