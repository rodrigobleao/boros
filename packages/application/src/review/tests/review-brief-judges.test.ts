import { describe, expect, it } from "vitest";
import { type ReviewBriefInput, reviewBriefOf } from "../review-brief.ts";

const MOST_NAMED_IN_A_LIST = 100;

const CHECKS_TITLE = "It changes what decides how a change is checked, or what tells an agent how to work:";
const TESTS_TITLE = "It takes lines away from tests:";
const FULL_LIST =
  "This list is full, so there may be more files than the ones it names. See them all with: git diff --numstat --no-renames release/2.x...HEAD\nIt prints one line for each file that the change touches. The second number of a line is how many lines the change takes away from that file, so every test with a second number other than 0 lost something. A `-` in place of the number is a file that is not text.";
const AFTER_THE_LISTS = "A change may not pass by weakening what judges it.";

const checks = (count: number) => Array.from({ length: count }, (_, index) => `scripts/check-${index}.sh`);
const tests = (count: number) => Array.from({ length: count }, (_, index) => `src/part-${index}.test.ts`);
const listed = (paths: readonly string[]) => paths.map((path) => `- ${path}`).join("\n");

function briefOfJudges(judges: ReviewBriefInput["judges"]): string {
  return reviewBriefOf({
    intent: "Sell books.",
    steps: [{ title: "Add the model" }],
    tier: "T2",
    trunk: "release/2.x",
    gates: [],
    guidance: "Leave style to the linter.",
    judges,
  });
}

describe("the files that judge a change, in the brief of its review", () => {
  it("say right under a full list of tests that there may be more, with the command that shows them all", () => {
    const full = tests(MOST_NAMED_IN_A_LIST);
    expect(briefOfJudges({ checks: [], tests: full })).toContain(
      `This change touches what judges it.\n${TESTS_TITLE}\n${listed(full)}\n${FULL_LIST}\n${AFTER_THE_LISTS}`,
    );
  });

  it("say the same right under a full list of checks", () => {
    const full = checks(MOST_NAMED_IN_A_LIST);
    expect(briefOfJudges({ checks: full, tests: [] })).toContain(
      `This change touches what judges it.\n${CHECKS_TITLE}\n${listed(full)}\n${FULL_LIST}\n${AFTER_THE_LISTS}`,
    );
  });

  it("say nothing of the kind when each list is one short of full", () => {
    const [someChecks, someTests] = [checks(MOST_NAMED_IN_A_LIST - 1), tests(MOST_NAMED_IN_A_LIST - 1)];
    const brief = briefOfJudges({ checks: someChecks, tests: someTests });
    expect(brief).toContain(
      `${CHECKS_TITLE}\n${listed(someChecks)}\n${TESTS_TITLE}\n${listed(someTests)}\n${AFTER_THE_LISTS}`,
    );
    expect(brief).not.toContain("there may be more files");
    expect(brief).not.toContain("--numstat");
  });

  it("say it under the full list alone when the other is not full", () => {
    const [allChecks, allTests] = [checks(MOST_NAMED_IN_A_LIST), tests(MOST_NAMED_IN_A_LIST)];
    const [someChecks, someTests] = [checks(MOST_NAMED_IN_A_LIST - 1), tests(MOST_NAMED_IN_A_LIST - 1)];
    expect(briefOfJudges({ checks: allChecks, tests: someTests })).toContain(
      `${CHECKS_TITLE}\n${listed(allChecks)}\n${FULL_LIST}\n${TESTS_TITLE}\n${listed(someTests)}\n${AFTER_THE_LISTS}`,
    );
    expect(briefOfJudges({ checks: someChecks, tests: allTests })).toContain(
      `${CHECKS_TITLE}\n${listed(someChecks)}\n${TESTS_TITLE}\n${listed(allTests)}\n${FULL_LIST}\n${AFTER_THE_LISTS}`,
    );
  });
});
