import { describe, expect, it } from "vitest";
import type { Run } from "../check-runs.ts";
import {
  nameChecksNotEndedWell,
  nameOtherUnendedChecks,
  nameUnendedChecks,
  tellRefusingRun,
  whereOf,
} from "../refusal-words.ts";

const SEEN = "https://github.com/acme/shop/actions/runs/41/job/7";

const ranAs = (name: string, conclusion: string | null, html_url?: string): Run => ({
  id: 7,
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  ...(html_url === undefined ? {} : { html_url }),
});

describe("where a check is seen", () => {
  it("is the address that GitHub gives, after a space", () => {
    expect(whereOf(ranAs("verify", "failure", SEEN))).toBe(` ${SEEN}`);
  });

  it("is nothing when GitHub gives no address", () => {
    expect(whereOf(ranAs("verify", "failure"))).toBe("");
  });
});

describe("a check that refused the work, as it is told", () => {
  it("is headed by its name, how it ended and where it is seen, above the end of what it printed", () => {
    const log = {
      kind: "read",
      tail: "3 tests failed\n",
      ranOutOfTime: false,
      couldTellNothing: false,
      refusedLists: "",
    } as const;
    expect(tellRefusingRun({ run: ranAs("verify", "failure", SEEN), log })).toEqual({
      name: "verify",
      heading: `The check verify at the remote ended as failure. ${SEEN}\nThe end of what it printed:`,
      printed: "3 tests failed\n",
    });
  });

  it.each([
    { kind: "absent" },
    { kind: "unreadable", why: "GitHub gave no answer" },
    { kind: "read", tail: "", ranOutOfTime: false, couldTellNothing: false, refusedLists: "" },
  ] as const)("is its heading alone when its log is $kind and holds nothing", (log) => {
    expect(tellRefusingRun({ run: ranAs("audit", "timed_out"), log })).toEqual({
      name: "audit",
      heading: "The check audit at the remote ended as timed_out.",
      printed: "",
    });
  });
});

describe("the checks that did not end well beside a refusal", () => {
  it("are named in one sentence, each with how it ended", () => {
    const runs = [ranAs("build", "stale"), ranAs("mutation", "failure")];
    expect(nameChecksNotEndedWell(runs)).toEqual([
      "These checks did not end well either: build (stale), mutation (failure).",
    ]);
  });

  it("give no sentence when there are none", () => {
    expect(nameChecksNotEndedWell([])).toEqual([]);
  });
});

describe("the checks that did not end in the time of the project", () => {
  it("are named in one sentence that says the time", () => {
    const runs = [ranAs("audit", null), ranAs("zip", null)];
    expect(nameUnendedChecks(runs, 60)).toEqual(["These checks did not end in 60 minutes: audit, zip."]);
  });

  it("give no sentence when there are none", () => {
    expect(nameUnendedChecks([], 60)).toEqual([]);
  });
});

describe("the other checks that had not ended", () => {
  it("are named in one sentence that says only that", () => {
    const runs = [ranAs("audit", null), ranAs("zip", null)];
    expect(nameOtherUnendedChecks(runs)).toEqual(["These checks had not ended: audit, zip."]);
  });

  it("give no sentence when there are none", () => {
    expect(nameOtherUnendedChecks([])).toEqual([]);
  });
});
