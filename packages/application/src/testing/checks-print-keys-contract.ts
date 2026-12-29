import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type MakeChecks, refusalOf } from "./checks-under-test.ts";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "./printed-keys.ts";

export function describeChecksThatPrintKeys(name: string, make: MakeChecks): void {
  describe(`${name}, when a check printed a key`, () => {
    it.each([
      { refusing: "one check", others: [] },
      { refusing: "two checks", others: ["audit"] },
    ])("say a mark in place of its line when $refusing refused the work", async ({ others }) => {
      const { checks, project, commit } = await make();
      const names = ["verify", ...others];
      const refused = await commit(
        names.map((each) => ({ kind: "refused", name: each, why: TEXT_WITH_KEY })),
      );
      const { detail } = refusalOf(await checks.judge(project, refused));
      expect(detail.split(TEXT_WITH_MARK)).toHaveLength(names.length + 1);
      expect(holdsPartOfPrintedKey(detail)).toBe(false);
    });

    it("say no part of a key that is where the words of each check are cut", async () => {
      const { checks, project, commit } = await make();
      for (const maxChars of [MAX_REMOTE_REFUSAL_DETAIL_CHARS, MAX_REMOTE_REFUSAL_DETAIL_CHARS / 2]) {
        for (const why of writeTextsWithKeyAtCut(maxChars)) {
          const refused = await commit([
            { kind: "refused", name: "audit", why },
            { kind: "refused", name: "verify", why },
          ]);
          const { detail } = refusalOf(await checks.judge(project, refused));
          expect(detail).toContain(MARK_OF_PRINTED_KEY);
          expect(holdsPartOfPrintedKey(detail)).toBe(false);
        }
      }
    });
  });
}
