import { describe, expect, it } from "vitest";
import { parseCheckRuns, sortAnsweringRuns } from "./check-runs.ts";
import { run } from "./testing/judging.ts";

describe("the runs of the checks of a commit, as GitHub lists them", () => {
  it("are read with their numbers, names and ends, one that still goes on among them", () => {
    const listed = [run("verify", "completed", "success", 7), run("lint", "in_progress", null, 8)];
    expect(parseCheckRuns({ total_count: 2, check_runs: listed })).toEqual(listed);
  });

  it.each([
    ["a number that is not whole", run("verify", "completed", "success", 7.5), "id"],
    ["an empty name", run("", "completed", "success", 7), "name"],
  ])("are refused when one has %s", (_what, wrong, field) => {
    const listed = [run("lint", "completed", "success", 1), wrong];
    expect(() => parseCheckRuns({ check_runs: listed })).toThrow(
      expect.objectContaining({ issues: [expect.objectContaining({ path: ["check_runs", 1, field] })] }),
    );
  });

  it("count one that ended and says not how among the failed, and neither the passed nor the dropped", () => {
    const unsaid = run("verify", "completed", null, 7);
    expect(sortAnsweringRuns([unsaid], [])).toEqual({ answering: [unsaid], failed: [unsaid], dropped: [] });
  });
});
