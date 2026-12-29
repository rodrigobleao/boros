import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_FIRST_LINES_OF_GATE_CHARS, MAX_PART_OF_KEY_CHARS } from "@boros/application";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
} from "@boros/application/testing";
import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  beginningOfOutput,
  endOfOutput,
  firstLinesOfOutput,
  MAX_REFUSAL_QUOTED_CHARS,
  refusalsQuotedFromOutput,
} from "../gate-output.ts";

const BYTES_READ = (MAX_GATE_DETAIL_CHARS + MAX_PART_OF_KEY_CHARS) * 4;
const BYTES_READ_FOR_FIRST_LINES = (MAX_FIRST_LINES_OF_GATE_CHARS + MAX_PART_OF_KEY_CHARS) * 4;
const CUTS_IN_KEY = [1, 9, 20, PRINTED_KEY.length - 9, PRINTED_KEY.length - 1];

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "gate-output-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function print(text: string): string {
  const path = join(folder, "output.txt");
  writeFileSync(path, text);
  return path;
}

function fillWithLinesOfKeys(chars: number): string {
  const line = `${PRINTED_KEY} ${".".repeat(900)}\n`;
  return line.repeat(Math.ceil(chars / line.length)).slice(-chars);
}

describe("what a gate printed, read from its file", () => {
  it.each([{ read: endOfOutput }, { read: beginningOfOutput }, { read: firstLinesOfOutput }])(
    "has a mark in place of a line that holds a key: $read.name",
    async ({ read }) => {
      expect(await read(print(TEXT_WITH_KEY))).toBe(TEXT_WITH_MARK);
    },
  );

  it.each([{ read: endOfOutput }, { read: beginningOfOutput }])(
    "is as it came when it holds no key and all of it is read: $read.name",
    async ({ read }) => {
      const printed = `first\r\n\t"é" ${"x".repeat(BYTES_READ - 19)}\r\nlast`;
      expect(Buffer.byteLength(printed)).toBe(BYTES_READ);
      expect(await read(print(printed))).toBe(printed);
    },
  );

  it("is read from its start up to the limit, and not one byte more", async () => {
    expect(await beginningOfOutput(print(".".repeat(BYTES_READ + 1)))).toBe(".".repeat(BYTES_READ));
  });

  it("is nothing when there is no file", async () => {
    const path = join(folder, "never-written.txt");
    expect(await Promise.all([endOfOutput(path), beginningOfOutput(path), firstLinesOfOutput(path)])).toEqual(
      ["", "", ""],
    );
  });

  it("holds no end of a key that is where the reading of its end starts", async () => {
    for (const at of CUTS_IN_KEY) {
      const rest = `\n${fillWithLinesOfKeys(BYTES_READ - (PRINTED_KEY.length - at) - 1)}`;
      const said = await endOfOutput(print(`${PRINTED_KEY}${rest}`));
      expect(said.startsWith("\n")).toBe(true);
      expect(said).toContain(MARK_OF_PRINTED_KEY);
      expect(holdsPartOfPrintedKey(said)).toBe(false);
    }
  });

  it.each([
    { read: beginningOfOutput, bytes: BYTES_READ },
    { read: firstLinesOfOutput, bytes: BYTES_READ_FOR_FIRST_LINES },
  ])(
    "holds no start of a key that is where the reading of its start ends: $read.name",
    async ({ read, bytes }) => {
      for (const at of CUTS_IN_KEY) {
        const before = `${fillWithLinesOfKeys(bytes - at - 5).trimEnd()}`;
        const said = await read(print(`${before.padEnd(bytes - at - 5, ".")}\nend ${PRINTED_KEY}\nlast`));
        expect(said.endsWith("\nend ") || said.endsWith("\nend")).toBe(true);
        expect(holdsPartOfPrintedKey(said)).toBe(false);
      }
    },
  );

  it("quotes a refusal of the sandbox with a mark in place of the line that holds a key, wherever it is cut", async () => {
    const refused = "Operation not permitted";
    const far = `${refused}: ${".".repeat(MAX_REFUSAL_QUOTED_CHARS - refused.length - 18)} ${PRINTED_KEY}`;
    const quoted = await refusalsQuotedFromOutput(print(`${refused}: ${PRINTED_KEY}\n${far}\n${refused}\n`));
    expect(quoted).toEqual([MARK_OF_PRINTED_KEY, MARK_OF_PRINTED_KEY, refused]);
  });
});
