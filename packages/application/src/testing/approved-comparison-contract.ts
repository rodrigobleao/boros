import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ComparisonWithApproved } from "../review/approved-comparison.ts";
import { clashing } from "./trunk-contract.ts";
import {
  first,
  labelOf,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  second,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const ENOUGH_CHARS = 10_000;
const NOTHING_BESIDE_ITS_LINES = { hasLinesLeftOut: false, differsBesideLines: false };

const PRICES_SETTLED = {
  path: "prices.txt",
  lines: [
    { side: "approved", change: "removed", text: "10" },
    { side: "approved", change: "added", text: "8" },
    { side: "present", change: "removed", text: "12" },
    { side: "present", change: "added", text: "9" },
  ],
  ...NOTHING_BESIDE_ITS_LINES,
};

async function approveClashAndSettle(
  under: WorkspacesUnderTest,
  settled: Readonly<Record<string, string>>,
): Promise<{ approved: CommitId; present: CommitId }> {
  const { workspaces, project } = under;
  const approved = await clashing(under);
  await workspaces.clearAndKeepReviewed(project, second, approved);
  const { path } = await workspaces.replant(project, second);
  for (const [file, content] of Object.entries(settled)) await under.write(path, file, content);
  const present = await workspaces.seal(project, second, { ...labelOf(2), step: 0 });
  return { approved, present };
}

function countCharsOfAnswer(answer: ComparisonWithApproved | undefined): number {
  if (answer?.kind !== "different") return 0;
  const texts = answer.files.flatMap(({ path, lines }) => [
    path,
    ...lines.flatMap(({ side, change, text }) => [side, change, text]),
  ]);
  return texts.join("").length;
}

export function describeComparisonWithApproved(name: string, make: MakeWorkspaces): void {
  describe(`${name}, comparing a change with the one that a review approved`, () => {
    it("answers the lines that settling a clash changed, each with its side, and not the other file that the trunk changed", async () => {
      const under = await make(STARTING_FILES);
      const commits = await approveClashAndSettle(under, { "prices.txt": "9\n" });

      expect(
        await under.workspaces.compareWithApprovedChange(under.project, {
          ...commits,
          maxChars: ENOUGH_CHARS,
        }),
      ).toEqual({ kind: "different", files: [PRICES_SETTLED], isCut: false });
    });

    it("says that nothing differs for a change that was put on a newer trunk and adds and takes away the same lines", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const approved = await sealed(under, first, { "prices.txt": "8\n", "notes.txt": "cheaper\n" });
      await workspaces.clearAndKeepReviewed(project, first, approved);
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      const outcome = await workspaces.integrate(project, first, approved);
      if (outcome.kind !== "rebased") throw new Error(`The stream was not rebased: ${outcome.kind}.`);

      expect(outcome.head).not.toBe(approved);
      const commits = { approved, present: outcome.head, maxChars: ENOUGH_CHARS };
      expect(await workspaces.compareWithApprovedChange(project, commits)).toEqual({ kind: "same" });
    });

    it("answers the same when it is asked twice and the trunk moved in between, and leaves the stream as it was", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const commits = {
        ...(await approveClashAndSettle(under, { "prices.txt": "9\n" })),
        maxChars: ENOUGH_CHARS,
      };
      const { path } = await workspaces.locate(project, second);
      await under.write(path, "loose.txt", "left by a run\n");
      const answered = await workspaces.compareWithApprovedChange(project, commits);
      await under.moveTrunk("prices.txt", "15\n");
      const trunk = CommitIdSchema.parse(await under.trunk());
      expect(await workspaces.trunkHead(project)).toBe(trunk);

      expect(await workspaces.compareWithApprovedChange(project, commits)).toEqual(answered);
      expect(answered).toMatchObject({ files: [PRICES_SETTLED] });
      expect(await workspaces.streamHead(project, second)).toBe(commits.present);
      expect(await under.read(path, "loose.txt")).toBe("left by a run\n");
      expect(await under.trunk()).toBe(trunk);
    });

    it("answers nothing when the repository does not hold the approved commit, and fails when it does not hold the present one", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const present = await sealed(under, first, { "prices.txt": "8\n" });
      const unknown = CommitIdSchema.parse("f".repeat(40));
      const maxChars = ENOUGH_CHARS;

      const withoutApproved = { approved: unknown, present, maxChars };
      expect(await workspaces.compareWithApprovedChange(project, withoutApproved)).toBeUndefined();
      const withoutPresent = { approved: present, present: unknown, maxChars };
      await expect(workspaces.compareWithApprovedChange(project, withoutPresent)).rejects.toThrow(unknown);
    });

    it("leaves out what does not fit in the characters it may have, says that it was cut and names the files as far as they fit", async () => {
      const under = await make(STARTING_FILES);
      const { workspaces, project } = under;
      const files = { "prices.txt": "9\n", "tables.txt": "one\ntwo\n" };
      const commits = await approveClashAndSettle(under, files);
      const compareWithin = (maxChars: number) =>
        workspaces.compareWithApprovedChange(project, { ...commits, maxChars });
      const whole = await compareWithin(ENOUGH_CHARS);
      const chars = countCharsOfAnswer(whole);

      expect(whole).toMatchObject({ isCut: false, files: [PRICES_SETTLED, { path: "tables.txt" }] });
      expect(await compareWithin(chars)).toEqual(whole);
      const cut = await compareWithin(chars - 1);
      expect(countCharsOfAnswer(cut)).toBeLessThan(chars);
      expect(cut).toMatchObject({
        isCut: true,
        files: [PRICES_SETTLED, { path: "tables.txt", lines: [{ text: "one" }], hasLinesLeftOut: true }],
      });
      expect(await compareWithin("prices.txt".length)).toEqual({
        kind: "different",
        files: [{ ...PRICES_SETTLED, lines: [], hasLinesLeftOut: true }],
        isCut: true,
      });
      expect(await compareWithin(0)).toEqual({ kind: "different", files: [], isCut: true });
    });

    it("names a file whose change differs and that has no lines to show: an empty one, and one that is no text", async () => {
      const under = await make(STARTING_FILES);
      const files = { "empty.txt": "", "picture.bin": "\0\n", "prices.txt": "8\n" };
      const { approved, present } = await approveClashAndSettle(under, files);
      const named = { lines: [], hasLinesLeftOut: false, differsBesideLines: true };

      expect(
        await under.workspaces.compareWithApprovedChange(under.project, {
          approved,
          present,
          maxChars: ENOUGH_CHARS,
        }),
      ).toMatchObject({
        files: [
          { path: "empty.txt", ...named },
          { path: "picture.bin", ...named },
          { path: "prices.txt", differsBesideLines: false },
        ],
      });
    });
  });
}
