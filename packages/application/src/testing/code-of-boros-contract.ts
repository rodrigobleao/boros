import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { CodeOfBoros } from "../installation/code-of-boros.ts";
import type { Awaitable } from "../ports.ts";

export type CodeOfBorosUnderTest = {
  readonly code: CodeOfBoros;
  readonly codeOutsideCheckout: CodeOfBoros;
  commit(files: Readonly<Record<string, string>>, parent?: CommitId): Awaitable<CommitId>;
  breakReading(): Awaitable<unknown>;
};

const RULE = "lint-rules/no-comment.grit";
const RULE_MOVED = "lint-rules/names/no-comment.grit";
const BRIEF = "packages/application/src/review/review-brief.ts";
const GUIDE = "AGENTS.md";

const AT_THE_STOP = {
  [RULE]: "refuse every comment\n",
  [BRIEF]: "ask for doc comments\n",
  [GUIDE]: "a map\n",
};
const NOT_THERE = CommitIdSchema.parse("0123456789abcdef0123456789abcdef01234567");
const CANNOT_TELL = { kind: "cannot_tell" };

export function describeCodeOfBoros(name: string, make: () => Awaitable<CodeOfBorosUnderTest>): void {
  const pathsToldBetween = async (code: CodeOfBoros, stoppedUnder: CommitId, running: CommitId) => {
    const changed = await code.pathsChangedInBoros(stoppedUnder, running);
    if (changed.kind !== "told") throw new Error("The code of boros could not tell what changed.");
    return [...changed.paths].sort();
  };

  describe(`${name}, asked which paths changed between two commits of boros`, () => {
    it("names each file that the commits between them changed, added or removed, by its path from the root, and no other", async () => {
      const { code, commit } = await make();
      const stop = await commit(AT_THE_STOP);
      const mended = { ...AT_THE_STOP, [RULE]: "refuse most comments\n" };
      const between = await commit(mended, stop);
      const running = await commit({ [RULE]: mended[RULE], [GUIDE]: "a map\n", NOTICE: "new\n" }, between);

      expect(await pathsToldBetween(code, stop, running)).toEqual(["NOTICE", RULE, BRIEF]);
      expect(await pathsToldBetween(code, stop, between)).toEqual([RULE]);
      expect(await pathsToldBetween(code, running, running)).toEqual([]);
    });

    it("names a file that was moved by its old path too", async () => {
      const { code, commit } = await make();
      const stop = await commit(AT_THE_STOP);
      const { [RULE]: moved, ...others } = AT_THE_STOP;
      const running = await commit({ ...others, [RULE_MOVED]: moved }, stop);

      expect(await pathsToldBetween(code, stop, running)).toEqual([RULE_MOVED, RULE]);
    });

    it("cannot tell when one of the commits is not there", async () => {
      const { code, commit } = await make();
      const there = await commit(AT_THE_STOP);

      expect(await code.pathsChangedInBoros(NOT_THERE, there)).toStrictEqual(CANNOT_TELL);
      expect(await code.pathsChangedInBoros(there, NOT_THERE)).toStrictEqual(CANNOT_TELL);
    });

    it("cannot tell when the commit of the stop is none that the running one grew from, as after a version was put back", async () => {
      const { code, commit } = await make();
      const older = await commit(AT_THE_STOP);
      const newer = await commit({ ...AT_THE_STOP, [RULE]: "refuse most comments\n" }, older);
      const beside = await commit({ ...AT_THE_STOP, [GUIDE]: "another map\n" }, older);

      expect(await code.pathsChangedInBoros(newer, older)).toStrictEqual(CANNOT_TELL);
      expect(await code.pathsChangedInBoros(newer, beside)).toStrictEqual(CANNOT_TELL);
      expect(await pathsToldBetween(code, older, beside)).toEqual([GUIDE]);
    });

    it("cannot tell when boros runs from no checkout", async () => {
      const { codeOutsideCheckout, commit } = await make();
      const stop = await commit(AT_THE_STOP);
      const running = await commit({}, stop);

      expect(await codeOutsideCheckout.pathsChangedInBoros(stop, running)).toStrictEqual(CANNOT_TELL);
    });

    it("gives the same answer when it is asked twice, whether or not it can tell", async () => {
      const { code, commit } = await make();
      const stop = await commit(AT_THE_STOP);
      const running = await commit({ ...AT_THE_STOP, [BRIEF]: "ask for tests\n" }, stop);
      const told = await code.pathsChangedInBoros(stop, running);
      const untold = await code.pathsChangedInBoros(running, stop);

      expect(told).toStrictEqual({ kind: "told", paths: [BRIEF] });
      expect(await code.pathsChangedInBoros(stop, running)).toStrictEqual(told);
      expect(await code.pathsChangedInBoros(running, stop)).toStrictEqual(untold);
    });

    it("fails when the reading fails, and does not answer that it cannot tell", async () => {
      const { code, commit, breakReading } = await make();
      const stop = await commit(AT_THE_STOP);
      const running = await commit({}, stop);
      await breakReading();

      await expect(code.pathsChangedInBoros(stop, running)).rejects.toThrow();
      await expect(code.pathsChangedInBoros(NOT_THERE, running)).rejects.toThrow();
    });
  });
}
