import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type RefusingCheck, shareDetailAmongRefusingChecks } from "../refusing-checks.ts";

const CUT_START = "[the start of the output is not shown]\n";
const OPENING_OF_REST = "These checks refused the work too: ";
const SEEN = "https://github.com/a-longer-name/of-a-repository/actions/runs/20512345678/job/58912345678";

const lastLinesOf = (name: string) =>
  `price.ts:12: no test of ${name} failed\n##[error]Process completed with exit code 1.\n`;

const refusingGateOfShards = (count: number): RefusingCheck[] =>
  ["mutation", ...Array.from({ length: count }, (_, index) => `mutation shard ${index + 1}`)]
    .sort()
    .map((name) => ({
      name,
      heading: `The check ${name} at the remote ended as failure. ${SEEN}\nThe end of what it printed:`,
      printed: `${"a line of the log\n".repeat(300)}${lastLinesOf(name)}`,
    }));

function expectEveryCheckToldOrNamed(checks: readonly RefusingCheck[], closing: readonly string[]) {
  const detail = shareDetailAmongRefusingChecks(checks, closing);
  const told = checks.filter(({ heading }) => detail.includes(`${heading}\n${CUT_START}`));
  expect(told.length).toBeGreaterThan(0);
  for (const { name } of told) expect(detail).toContain(lastLinesOf(name));

  const [sentenceOfRest = "", ...after] = detail.slice(detail.indexOf(OPENING_OF_REST)).split("\n");
  const namesOfRest = sentenceOfRest.slice(OPENING_OF_REST.length, -".".length).split(", ");
  expect([...told.map(({ name }) => name), ...namesOfRest]).toEqual(checks.map(({ name }) => name));
  expect(after).toEqual(closing);
  expect(detail.length).toBeLessThanOrEqual(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
}

describe("the detail of a refusal by the shards of a mutation gate and the check that sums them up", () => {
  it("gives the end of each of the five checks when four shards refused", () => {
    const checks = refusingGateOfShards(4);
    expect(checks).toHaveLength(5);
    const detail = shareDetailAmongRefusingChecks(checks, []);
    for (const { name, heading } of checks) {
      expect(detail).toContain(`${heading}\n${CUT_START}`);
      expect(detail).toContain(lastLinesOf(name));
    }
    expect(detail).not.toContain("refused the work too");
  });

  it("names all seventeen checks when sixteen shards refused, the first fifteen with the end of what they printed", () => {
    const checks = refusingGateOfShards(16);
    expect(checks).toHaveLength(17);
    expectEveryCheckToldOrNamed(checks, []);
    const endsTold = shareDetailAmongRefusingChecks(checks, []).split(CUT_START).slice(1);
    expect(endsTold).toHaveLength(15);
  });

  it("names all seventeen checks also before sentences that name the other checks of the workflow", () => {
    const closings = [
      [
        "These checks did not end well either: key-scan (startup_failure), pattern-scan (startup_failure), sandbox-on-macos (startup_failure), verify (startup_failure).",
      ],
      ["These checks did not end in 90 minutes: key-scan, pattern-scan, sandbox-on-macos, verify."],
      ["These checks had not ended: key-scan, pattern-scan, sandbox-on-macos, verify."],
      [
        "These checks did not end well either: key-scan (startup_failure), pattern-scan (startup_failure).",
        "These checks did not end in 90 minutes: sandbox-on-macos.",
        "These checks had not ended: verify.",
      ],
    ];
    for (const closing of closings) expectEveryCheckToldOrNamed(refusingGateOfShards(16), closing);
  });
});
