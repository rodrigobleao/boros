import { describe, expect, it } from "vitest";
import { historyOfBodies, planned } from "../../testing/stored.ts";
import { listRoundsOfWork } from "../rounds.ts";

describe("a step that was committed, when nobody read which files it changed", () => {
  it("is told by its commit, and nothing is said of its files", () => {
    const commit = "a".repeat(40);
    const history = historyOfBodies("books", [
      [1, planned()],
      [2, { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake", model: "coder" } }],
      [3, { type: "StepSealed", step: 0, commit }],
    ]);
    const rounds = listRoundsOfWork(history, { pathsOfLastSeals: "not_read", standing: new Set() });
    expect(rounds.map(({ lines }) => lines)).toEqual([[`The step was committed as ${commit}.`]]);
  });
});
