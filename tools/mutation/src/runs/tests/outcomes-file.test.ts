import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, expectTypeOf, it } from "vitest";
import { outcome } from "../../testing/found.ts";
import { isJudgedResult, isNoticedResult, type Outcome, RESULTS } from "../outcome.ts";
import { OutcomesFileSchema, writeOutcomesFile } from "../outcomes-file.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-mutation-outcomes-file-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const ENTRY = { file: "src/price.ts", line: 1, shown: "a wrong change", result: "noticed" };

describe("the file of the outcomes", () => {
  it("holds the file, the line, what was done and the result of each, and is read back by its schema", () => {
    const path = join(folder, "outcomes.json");
    const results = ["noticed", "timed out", "unnoticed", "unreached", "unheld", "unjudged"] as const;
    writeOutcomesFile(
      path,
      results.map((result, index) => outcome("src/price.ts", index + 1, "a wrong change", result)),
    );
    const read: unknown = JSON.parse(readFileSync(path, "utf8"));
    expect(read).toEqual([
      { file: "src/price.ts", line: 1, shown: "a wrong change", result: "noticed" },
      { file: "src/price.ts", line: 2, shown: "a wrong change", result: "timed out" },
      { file: "src/price.ts", line: 3, shown: "a wrong change", result: "unnoticed" },
      { file: "src/price.ts", line: 4, shown: "a wrong change", result: "unreached" },
      { file: "src/price.ts", line: 5, shown: "a wrong change", result: "unheld" },
      { file: "src/price.ts", line: 6, shown: "a wrong change", result: "unjudged" },
    ]);
    expect(OutcomesFileSchema.parse(read)).toEqual(read);
  });

  it("is refused when an entry has a key too many, a line that is none, or a result that is none", () => {
    expect(OutcomesFileSchema.safeParse([ENTRY]).success).toBe(true);
    for (const wrong of [{ more: 1 }, { line: 0 }, { line: 1.5 }, { result: "passed" }])
      expect(OutcomesFileSchema.safeParse([{ ...ENTRY, ...wrong }]).success).toBe(false);
  });
});

describe("the test file that noticed a wrong change", () => {
  it("is there to name only where the result is that a test noticed it", () => {
    type Naming = Extract<Outcome, { readonly noticedBy: unknown }>;
    expectTypeOf<Naming["result"]>().toEqualTypeOf<"noticed">();
    expectTypeOf<Exclude<Outcome, Naming>["result"]>().toEqualTypeOf<
      "timed out" | "unnoticed" | "unreached" | "unheld" | "unjudged"
    >();
  });
});

describe("the results that count as noticed", () => {
  it("are a test that failed and a run that was ended for taking too long, and no other", () => {
    expect(isNoticedResult("noticed")).toBe(true);
    expect(isNoticedResult("timed out")).toBe(true);
    expect(isNoticedResult("unnoticed")).toBe(false);
    expect(isNoticedResult("unreached")).toBe(false);
    expect(isNoticedResult("unheld")).toBe(false);
    expect(isNoticedResult("unjudged")).toBe(false);
  });

  it("are among the judged ones, which are all but the one left to the forge", () => {
    expect(RESULTS.filter(isJudgedResult)).toEqual([
      "noticed",
      "timed out",
      "unnoticed",
      "unreached",
      "unheld",
    ]);
  });
});
