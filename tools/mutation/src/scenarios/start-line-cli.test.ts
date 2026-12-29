import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SEED_GIVEN } from "../testing/found.ts";
import { runMutationToolPrintingToFile } from "../testing/mutation-tool.ts";
import { addingAll, makeBare, namesCode, PRICE, PRICE_TEST } from "../testing/shop.ts";

vi.setConfig({ testTimeout: 180_000 });

const top = mkdtempSync(join(tmpdir(), "boros-mutation-start-line-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

const LABEL = "packages/shop/src/label.ts";

const VERDICT = [
  "Mutation: 3 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
  SEED_GIVEN,
];

const RecordSchema = z.string();

function testThatRecordsWhatWasPrinted(output: string, records: string): string {
  return `import { appendFileSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
appendFileSync(${JSON.stringify(records)}, JSON.stringify(readFileSync(${JSON.stringify(output)}, "utf8")) + "\\n");
const price = await import("./price.ts");
const label = await import("./label.ts");
it("holds the names of both files", () => {
  expect([price.NAME0, label.NAME0, label.NAME1]).toEqual(["name0", "name0", "name1"]);
});
`;
}

function tryChangeOfTwoFiles(more: readonly string[]) {
  const inside = mkdtempSync(join(top, "change-"));
  const root = join(inside, "project");
  const patch = join(inside, "change.patch");
  const output = join(inside, "output");
  const records = join(inside, "records");
  const code = { [PRICE]: namesCode(1), [LABEL]: namesCode(2) };
  makeBare(root, { ...code, [PRICE_TEST]: testThatRecordsWhatWasPrinted(output, records) });
  writeFileSync(
    patch,
    Object.entries(code)
      .map(([file, text]) => addingAll(file, text))
      .join(""),
  );
  const asked = ["--root", root, "--patch", patch, "--copies", "1", ...more];
  const { status, printed } = runMutationToolPrintingToFile(asked, output);
  const [printedAtFirstStart = ""] = readFileSync(records, "utf8")
    .trimEnd()
    .split("\n")
    .map((record) => RecordSchema.parse(JSON.parse(record)));
  return { status, printed, printedAtFirstStart };
}

describe("what the mutation tool has printed when it starts the first test file", () => {
  it.each([
    [
      "a whole change",
      [],
      "Mutation: 3 wrong changes to try, in 2 files. The verdict comes last, at the end of what is printed: until then nothing is judged.\n",
    ],
    [
      "a shard",
      ["--shard", "1/1"],
      "Mutation: shard 1 of 1: 3 of the 3 wrong changes to try, in 2 files. The verdict comes last, at the end of what is printed: until then nothing is judged.\n",
    ],
    [
      "a shard given a folder of prepared parts",
      ["--shard", "1/1", "--prepared", join(top, "parts")],
      "Split of the wrong changes: hash\nMutation: shard 1 of 1: 3 of the 3 wrong changes to try, in 2 files. The verdict comes last, at the end of what is printed: until then nothing is judged.\n",
    ],
  ])("says for %s what it will try and that the verdict comes last, as it then does", (_, more, said) => {
    const { status, printed, printedAtFirstStart } = tryChangeOfTwoFiles(more);
    expect(printedAtFirstStart.slice(0, said.length)).toBe(said);
    expect(printedAtFirstStart).not.toContain(VERDICT[0]);
    expect(printed.startsWith(printedAtFirstStart)).toBe(true);
    expect(printed.trimEnd().split("\n").slice(-2)).toEqual(VERDICT);
    expect(status).toBe(0);
  });
});
