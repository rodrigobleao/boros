import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, policy } from "./arbitraries.ts";
import { walk } from "./walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 3_000, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const told = (await fc.sample(fc.tuple(plan, policy, choices), SAME_WALKS_EVERY_TIME))
  .flatMap(([steps, limits, picks]) => walk(steps, limits, picks, true))
  .flatMap(({ before, command }) =>
    command.type === "RecordWorkStartLost" ? [{ status: before.status, command }] : [],
  );

describe("the starts that a walk tells a stream were lost", () => {
  it("are of a run and of gates, also of a stream that stops or is over", () => {
    expect(told.map(({ status }) => status)).toEqual(
      expect.arrayContaining(["running", "verifying", "integrating", "stopping", "parked", "merged"]),
    );
    expect(new Set(told.map(({ command }) => command.work))).toEqual(new Set(["run", "gates"]));
  });

  it("ended in each way, with each other fact known and not known", () => {
    const facts = ["lastAliveAt", "ranForMs", "outputEnd"] as const;
    const seen = told.flatMap(({ command }) =>
      facts.map(
        (fact) => `${command.ending.kind}, ${fact} ${command[fact] === undefined ? "absent" : "known"}`,
      ),
    );
    const expected = ["exit_code", "signal", "ended_by_boros", "not_known"].flatMap((kind) =>
      facts.flatMap((fact) => [`${kind}, ${fact} absent`, `${kind}, ${fact} known`]),
    );
    expect([...new Set(seen)].sort()).toEqual(expected.sort());
  });
});
