import { TEST_PROJECT } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { PASSED } from "../../testing/trunk-rehearsals.ts";
import { findRefusalOfRehearsal } from "../update-rehearsal.ts";

const { project: _project, ...OF_NO_PROJECT } = PASSED;
const FAILED = {
  ...PASSED,
  status: "wrong",
  seen: 'The gate "tests" failed.',
  said: "FAIL a.test.ts\n1 failed",
};
const GIT_IS_WELL = { name: "git", status: "ok", seen: "git is there." };
const GIT_IS_MISSING = { name: "git", status: "wrong", seen: "git cannot be run.", said: "ENOENT" };
const ENDED_WITH_1 = "node ended with 1.";

function writeAnswer(...findings: readonly object[]): string {
  return JSON.stringify({ canWork: true, findings });
}

function judgeOutputOfDoctor(succeeded: boolean, ...lines: readonly string[]) {
  return findRefusalOfRehearsal({ succeeded, output: lines.join("\n") }, TEST_PROJECT);
}

describe("a doctor that ended with 0 and whose rehearsal of the project passed", () => {
  it.each<[string, readonly string[]]>([
    ["says ok", [writeAnswer(GIT_IS_WELL, PASSED)]],
    ["says that the project names no command", [writeAnswer({ ...PASSED, status: "absent" })]],
    ["warned on the error output", ["ExperimentalWarning: SQLite", "(Use `node`)", writeAnswer(PASSED)]],
    [
      "says more than this boros knows",
      [writeAnswer({ ...PASSED, tookMs: 5 }, { ...GIT_IS_WELL, status: "new" })],
    ],
  ])("is no refusal when it %s", (_what, lines) => {
    expect(judgeOutputOfDoctor(true, ...lines)).toBeUndefined();
  });
});

describe("a rehearsal that did not pass", () => {
  it("is told with its sentence, what it said and what came after the answer", () => {
    const lines = ["a warning", writeAnswer(GIT_IS_WELL, FAILED), "more", ENDED_WITH_1];
    expect(judgeOutputOfDoctor(false, ...lines)).toEqual({
      printed: 'The gate "tests" failed.\nFAIL a.test.ts\n1 failed\nmore\nnode ended with 1.',
      kept: "start",
    });
  });

  it("is told before anything else that the doctor found wrong", () => {
    expect(judgeOutputOfDoctor(false, writeAnswer(GIT_IS_MISSING, FAILED), ENDED_WITH_1)).toEqual({
      printed: 'The gate "tests" failed.\nFAIL a.test.ts\n1 failed\nnode ended with 1.',
      kept: "start",
    });
  });

  it.each<[string, object]>([
    ["warned", { ...PASSED, status: "warn", seen: "It was cut short." }],
    [
      "is of no project, as when another is under way",
      { ...OF_NO_PROJECT, status: "warn", seen: "It was cut short." },
    ],
    ["has a status that this boros does not know", { ...PASSED, status: "new", seen: "It was cut short." }],
  ])("is a refusal though the doctor ended with 0, when it %s", (_what, finding) => {
    expect(judgeOutputOfDoctor(true, writeAnswer(GIT_IS_WELL, finding))).toEqual({
      printed: "It was cut short.",
      kept: "start",
    });
  });

  it("is read in the last answer, whatever the error output held before it", () => {
    expect(
      judgeOutputOfDoctor(true, writeAnswer(PASSED), writeAnswer({ ...PASSED, status: "warn" })),
    ).toEqual({
      printed: PASSED.seen,
      kept: "start",
    });
  });
});

describe("a doctor whose rehearsal of the project is not known to have failed", () => {
  it("is a refusal that says what else is wrong when it did not end with 0", () => {
    const answer = writeAnswer(GIT_IS_WELL, GIT_IS_MISSING, PASSED);
    expect(judgeOutputOfDoctor(false, answer, ENDED_WITH_1)).toEqual({
      printed: "git cannot be run.\nENOENT\nnode ended with 1.",
      kept: "start",
    });
  });

  it.each<[string, boolean, readonly string[]]>([
    ["found nothing wrong and did not end with 0", false, [writeAnswer(GIT_IS_WELL, PASSED), ENDED_WITH_1]],
    ["speaks of no rehearsal", true, [writeAnswer({ ...GIT_IS_WELL, project: "shop" })]],
    ["rehearsed another project", true, [writeAnswer({ ...PASSED, project: "blog" })]],
    ["names no project that it rehearsed", true, [writeAnswer(OF_NO_PROJECT)]],
    ["found nothing", true, [writeAnswer()]],
    ["printed no JSON", true, ["usage: boros"]],
    ["printed nothing", true, []],
    ["printed JSON with no findings", true, ['{"canWork":true}']],
    ["printed findings of another shape", true, ['{"canWork":true,"findings":["ok"]}']],
  ])("is a refusal that keeps the end of what was printed when it %s", (_what, succeeded, lines) => {
    expect(judgeOutputOfDoctor(succeeded, ...lines)).toEqual({ printed: lines.join("\n"), kept: "end" });
  });
});
