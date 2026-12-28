import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { madeUpKey, realLookingKey } from "../../testing/keys.ts";
import { patchWithLines, plainLineText, type TextOfLine } from "../../testing/patches.ts";
import {
  findKeysInAddedLines,
  findKeysInPatch,
  LINE_TOO_LONG_TO_CHECK,
  MAX_CHECKED_LINE_CHARS,
} from "../find-keys.ts";
import { BOROS_TOKEN_PREFIX } from "../formats.ts";

const TOKEN = `${BOROS_TOKEN_PREFIX}Q7m-Z2r_K9vB4nQ7m-Z2r_K9vB4nQ7m-Z2r_K9vB4nQ`;
const FINDING_FIELDS = ["file", "kind", "line"];

const lineWithRealLookingKey: fc.Arbitrary<TextOfLine> = realLookingKey.map(({ kind, key }) => ({
  text: `const value = "${key}";`,
  keyKind: kind,
}));

const lineWithMadeUpKey: fc.Arbitrary<TextOfLine> = madeUpKey.map(({ key }) => ({
  text: `const value = "${key}";`,
}));

const lineTooLongToCheck: fc.Arbitrary<TextOfLine> = fc
  .tuple(fc.option(realLookingKey, { nil: undefined }), fc.integer({ min: 1, max: 200 }))
  .map(([key, over]) => {
    const start = key === undefined ? "" : `${key.key} `;
    return { text: `${start}${"a".repeat(MAX_CHECKED_LINE_CHARS + over - start.length)}` };
  });

describe("the check of the lines that a patch adds for keys", () => {
  it("finds a key in an added line, by path, line and kind", () => {
    const patch = [
      "--- a/.env",
      "+++ b/.env",
      "@@ -4,2 +4,3 @@",
      " NAME=boros",
      "-TOKEN=",
      `+TOKEN=${TOKEN}`,
      " PORT=80",
      "",
    ];

    expect(findKeysInPatch(patch.join("\n"))).toEqual([
      { file: { kind: "named", path: ".env" }, line: 5, kind: "boros token" },
    ]);
  });

  it("finds no key in a line that the patch removes or keeps", () => {
    const patch = ["--- a/.env", "+++ b/.env", "@@ -1,2 +1,1 @@", ` KEPT=${TOKEN}`, `-TOKEN=${TOKEN}`, ""];

    expect(findKeysInPatch(patch.join("\n"))).toEqual([]);
  });

  it("refuses a line over the limit by name, and looks for no key in it", () => {
    const justOver = `${TOKEN} ${"a".repeat(MAX_CHECKED_LINE_CHARS - TOKEN.length)}`;
    const atTheLimit = justOver.slice(0, MAX_CHECKED_LINE_CHARS);

    expect(
      findKeysInAddedLines([{ file: { kind: "named", path: "dist/app.js" }, line: 1, text: justOver }]),
    ).toEqual([{ file: { kind: "named", path: "dist/app.js" }, line: 1, kind: "line too long to check" }]);
    expect(
      findKeysInAddedLines([{ file: { kind: "named", path: "dist/app.js" }, line: 1, text: atTheLimit }]),
    ).toEqual([{ file: { kind: "named", path: "dist/app.js" }, line: 1, kind: "boros token" }]);
  });

  it("finds keys only in the lines a patch adds, at their paths and lines", async () => {
    await fc.assert(
      fc.property(patchWithLines(fc.oneof(plainLineText, lineWithRealLookingKey)), (patch) => {
        const expected = patch.added.flatMap(({ file, line, keyKind }) =>
          keyKind === undefined ? [] : [{ file, line, kind: keyKind }],
        );
        expect(findKeysInPatch(patch.text)).toEqual(expected);
      }),
    );
  });

  it("never writes a key, or the end of one, in a finding", async () => {
    await fc.assert(
      fc.property(
        patchWithLines(fc.oneof(plainLineText, lineWithRealLookingKey)),
        realLookingKey,
        (patch, extra) => {
          const text = `${patch.text}+++ b/extra.ts\n@@ -0,0 +1 @@\n+${extra.key}\n`;
          const findings = findKeysInPatch(text);
          expect(findings).toContainEqual({
            file: { kind: "named", path: "extra.ts" },
            line: 1,
            kind: extra.kind,
          });
          for (const finding of findings) {
            expect(Object.keys(finding).sort()).toEqual(FINDING_FIELDS);
            const written = JSON.stringify(finding);
            expect(written).not.toContain(extra.key);
            expect(written).not.toContain(extra.key.slice(-8));
          }
        },
      ),
    );
  });

  it("never finds a value that says it is made up", async () => {
    await fc.assert(
      fc.property(patchWithLines(fc.oneof(plainLineText, lineWithMadeUpKey)), (patch) => {
        expect(findKeysInPatch(patch.text)).toEqual([]);
      }),
    );
  });

  it("refuses every added line over the limit as too long, and nothing else in it", async () => {
    await fc.assert(
      fc.property(patchWithLines(fc.oneof(plainLineText, lineTooLongToCheck)), (patch) => {
        const expected = patch.added.flatMap(({ file, line, text }) =>
          text.length > MAX_CHECKED_LINE_CHARS ? [{ file, line, kind: LINE_TOO_LONG_TO_CHECK }] : [],
        );
        expect(findKeysInPatch(patch.text)).toEqual(expected);
      }),
    );
  });
});
