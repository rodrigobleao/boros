import { describe, expect, it } from "vitest";
import {
  issuesUnderReading,
  pointShown,
  proofInTest,
  TEST_OF_BOOKS,
  worthDoing,
} from "../../testing/readings-of-issues.ts";

const LATER = "src/later.ts";
const outOfDate = (proof: object) => ({ kind: "out_of_date", changed: "Books have a price.", proof });

describe("an answer about an issue, when the trunk moves while its reader is at work", () => {
  it("is held against the commit that was read, and not against what the trunk took since", async () => {
    const { app, read, answerOf } = issuesUnderReading({ issues: 5 });
    const { repository } = app.world.memory;
    const readAt = app.world.trunk;
    app.world.onPropose = () => {
      repository.land(TEST_OF_BOOKS, "// nothing is sold\n");
      repository.land(LATER, "export const sold = true;\n");
      const commit = app.world.trunk;
      const answers = [
        outOfDate({ kind: "file", ...proofInTest() }),
        outOfDate({ kind: "file", file: LATER, quote: "export const sold" }),
        outOfDate({ kind: "commit", commit }),
        { kind: "done", commit, points: [pointShown()] },
        worthDoing({ files: [{ path: LATER, isNew: false }] }),
      ];
      return { issues: answers.map((answer, index) => ({ number: index + 1, answer })) };
    };
    await read();
    expect(await answerOf(1)).toMatchObject({ commit: readAt, answer: { kind: "out_of_date" } });
    const notThere = `the commit "${app.world.trunk}" is not on the trunk`;
    const why = await Promise.all([2, 3, 4, 5].map(async (issue) => (await answerOf(issue))?.answer));
    expect(why).toEqual([
      { kind: "not_known", why: `the file "${LATER}" is not on the trunk` },
      { kind: "not_known", why: notThere },
      { kind: "not_known", why: notThere },
      { kind: "not_known", why: `the file "${LATER}" is not on the trunk, and is not said to be new` },
    ]);
  });
});

describe("the proofs of an answer about an issue", () => {
  it("are looked for in the repository of its own project", async () => {
    const { app, project, read, answerWith } = issuesUnderReading({ issues: 1 });
    const { world } = app;
    const { trunkFile, findCommitOnTrunk } = world;
    const lookedIn: string[] = [];
    world.trunkFile = (looked, ...asked) => {
      lookedIn.push(`a file of ${looked.id}`);
      return trunkFile(looked, ...asked);
    };
    world.findCommitOnTrunk = (looked, ...asked) => {
      lookedIn.push(`a commit of ${looked.id}`);
      return findCommitOnTrunk(looked, ...asked);
    };
    answerWith({ 1: { kind: "done", commit: world.trunk, points: [pointShown()] } });
    expect(await read()).toEqual({ problems: [] });
    expect(lookedIn).toEqual([`a commit of ${project.id}`, `a file of ${project.id}`]);
  });
});
