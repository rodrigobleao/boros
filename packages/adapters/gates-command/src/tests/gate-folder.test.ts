import { describe, expect, it } from "vitest";
import { writeWhatGateIsAsked } from "../gate-folder.ts";
import { gateOfNode, roundOfGates } from "../testing/rounds-of-gates.ts";

describe("what a gate is asked, as its folder keeps it", () => {
  const gate = gateOfNode("0");
  const asked = { ...roundOfGates("/shop", [gate]), environment: { STORE_DIR: "/store" } };
  const withNoLoss = JSON.stringify([gate.command, gate.timeoutMs, { STORE_DIR: "/store" }, null]);

  it("is the text of an older boros for a run that lost no start, so its answers are still found", () => {
    expect(writeWhatGateIsAsked(gate, asked)).toBe(withNoLoss);
    expect(writeWhatGateIsAsked({ ...gate, lostStartsOfItsRun: 0 }, asked)).toBe(withNoLoss);
    expect(writeWhatGateIsAsked({ ...gate, unheld: true }, asked)).toBe(
      `${withNoLoss.slice(0, -1)},{"unheld":true}]`,
    );
  });

  it("says how many starts its run lost, so each is asked something else", () => {
    expect(writeWhatGateIsAsked({ ...gate, lostStartsOfItsRun: 2 }, asked)).toBe(
      `${withNoLoss.slice(0, -1)},{"lostStartsOfItsRun":2}]`,
    );
  });
});
