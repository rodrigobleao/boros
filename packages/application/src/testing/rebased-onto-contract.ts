import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  first,
  type MakeWorkspaces,
  STARTING_FILES,
  sealed,
  type WorkspacesUnderTest,
} from "./workspaces-under-test.ts";

const COMMIT_NOBODY_MADE = CommitIdSchema.parse("f".repeat(40));

async function rebaseFirstStreamOfTwoSteps(under: WorkspacesUnderTest) {
  await sealed(under, first, { "model.txt": "a book\n" }, 1);
  const verified = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);
  await under.moveTrunk("README.md", "A shop, with maps.\n");
  const outcome = await under.workspaces.integrate(under.project, first, verified);
  if (outcome.kind !== "rebased") throw new Error(`The stream was not rebased: ${outcome.kind}.`);
  return { verified, outcome };
}

export function describeRebasedOnto(name: string, make: MakeWorkspaces): void {
  const enterWith = (under: WorkspacesUnderTest, verified: CommitId) =>
    under.workspaces.integrate(under.project, first, verified);

  describe(`${name}, saying onto which trunk commit it rebased a stream`, () => {
    it("names the trunk commit under the new head that it made", async () => {
      const under = await make(STARTING_FILES);
      const { verified, outcome } = await rebaseFirstStreamOfTwoSteps(under);

      expect(outcome).toStrictEqual({ kind: "rebased", head: outcome.head, onto: await under.trunk() });
      expect(outcome.head).not.toBe(verified);
      expect(await under.workspaces.trunkCommitUnder(under.project, first)).toBe(outcome.onto);
    });

    it("names the same head and the same trunk commit to a boros that asks again with the commit from before, also once the trunk moved on", async () => {
      const under = await make(STARTING_FILES);
      const { verified, outcome } = await rebaseFirstStreamOfTwoSteps(under);
      expect(outcome.onto).toBe(await under.trunk());

      expect(await enterWith(under, verified)).toStrictEqual(outcome);
      await under.moveTrunk("prices.txt", "12\n");
      expect(await enterWith(under, verified)).toStrictEqual(outcome);
      expect(outcome.onto).not.toBe(await under.trunk());
    });

    it("names the newer trunk commit once the stream is rebased again", async () => {
      const under = await make(STARTING_FILES);
      const { outcome } = await rebaseFirstStreamOfTwoSteps(under);
      await under.moveTrunk("prices.txt", "12\n");
      const again = await enterWith(under, outcome.head);

      expect(again).toStrictEqual({
        kind: "rebased",
        head: await under.workspaces.streamHead(under.project, first),
        onto: await under.trunk(),
      });
      expect(again).not.toStrictEqual(outcome);
      expect(await enterWith(under, outcome.head)).toStrictEqual(again);
    });

    it("names none for a branch that something else moved, whether the trunk moved too or not", async () => {
      const under = await make(STARTING_FILES);
      const verified = await sealed(under, first, { "model.txt": "a book\n" }, 1);
      const head = await sealed(under, first, { "endpoint.txt": "GET /books\n" }, 2);

      expect(await enterWith(under, verified)).toStrictEqual({ kind: "rebased", head });
      await under.moveTrunk("README.md", "A shop, with maps.\n");
      expect(await enterWith(under, verified)).toStrictEqual({ kind: "rebased", head });
    });

    it("names none once a commit was added on top of what it rebased", async () => {
      const under = await make(STARTING_FILES);
      const { verified, outcome } = await rebaseFirstStreamOfTwoSteps(under);
      const head = await sealed(under, first, { "notes.txt": "added since\n" }, 3);

      expect(head).not.toBe(outcome.head);
      expect(await enterWith(under, verified)).toStrictEqual({ kind: "rebased", head });
      expect(await enterWith(under, verified)).toStrictEqual({ kind: "rebased", head });
    });

    it("names none once the trunk was moved back to before the commit that it rebased onto", async () => {
      const under = await make(STARTING_FILES);
      const start = await under.workspaces.trunkHead(under.project);
      const { verified, outcome } = await rebaseFirstStreamOfTwoSteps(under);
      await under.moveTrunkBackTo(start);

      expect(await enterWith(under, verified)).toStrictEqual({ kind: "rebased", head: outcome.head });
      expect(await under.trunk()).toBe(start);
    });

    it("names none when the commit it is asked with is one that the repository does not hold", async () => {
      const under = await make(STARTING_FILES);
      const { outcome } = await rebaseFirstStreamOfTwoSteps(under);

      expect(await enterWith(under, COMMIT_NOBODY_MADE)).toStrictEqual({
        kind: "rebased",
        head: outcome.head,
      });
    });
  });
}
