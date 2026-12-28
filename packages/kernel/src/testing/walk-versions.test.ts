import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan } from "./arbitraries.ts";
import {
  isTakenUpForNewVersion,
  policyAcrossVersions,
  startsOfBoros,
  walkAcrossVersions,
} from "./walk-versions.ts";

const WALK_COUNT = 3_000;
const WALK_SEED = 1;
const SAME_WALKS_EVERY_TIME = { numRuns: WALK_COUNT, seed: WALK_SEED };

describe("the walks across versions of boros that a property draws", () => {
  const starts = fc.tuple(plan, policyAcrossVersions, startsOfBoros);
  const drawnWalks = fc
    .sample(starts, SAME_WALKS_EVERY_TIME)
    .then((drawn) => drawn.map((drawnWalk) => walkAcrossVersions(...drawnWalk)));

  it("take a stream up for a new version after a park for either reason, and refuse one whose cause is in the work or whose version is the same", async () => {
    const told = (await drawnWalks).flat().flatMap(({ before, command, commit, events }) => {
      const isTold = command.type === "ResumeStream" && command.newVersionRuns === true;
      if (!isTold || before.status !== "parked" || before.causeLiesIn === undefined) return [];
      const isSameVersion = before.borosCommit !== undefined && before.borosCommit === commit;
      const outcome = events.length > 0 ? "taken up" : "refused";
      return [
        `${before.reason}, ${before.causeLiesIn.kind}, ${isSameVersion ? "same" : "other"} version, ${outcome}`,
      ];
    });
    const reasons = ["attempts_exhausted", "review_not_converging"];
    const reached = new Set(told);
    for (const reason of reasons) {
      expect(reached).toContain(`${reason}, boros, other version, taken up`);
      expect(reached).toContain(`${reason}, boros, same version, refused`);
      expect(reached).toContain(`${reason}, work, other version, refused`);
      expect(reached).not.toContain(`${reason}, boros, same version, taken up`);
    }
  });

  it("take some stream up twice under one commit, once it stopped under another in between", async () => {
    const twice = (await drawnWalks).filter((turns) => {
      const commits = turns.filter(isTakenUpForNewVersion).map(({ commit }) => commit);
      return new Set(commits).size < commits.length;
    });
    expect(twice.length).toBeGreaterThan(0);
  });
});
