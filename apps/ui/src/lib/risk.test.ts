import { Risk } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { riskLook } from "./risk";

describe("a card's risk on the board", () => {
  it.each([
    ["high", "high risk", "risk-high"],
    ["medium", "medium risk", "risk-medium"],
    ["low", "low risk", "risk-low"],
  ] as const)("names %s and paints it with its own colour role", (risk, label, role) => {
    const look = riskLook(risk);
    expect(look.label).toBe(label);
    expect(look.className.split(" ")).toEqual([`border-${role}`, `bg-${role}/10`, `text-${role}`]);
  });

  it.each([
    ["high", /merge waits for your approval.*self-consumption may start it.*reviewer/],
    ["medium", /merges without your approval.*self-consumption may start it/],
    ["low", /merges without your approval.*self-consumption may start it.*same as medium/],
  ] as const)("explains what %s risk changes", (risk, explanation) => {
    expect(riskLook(risk).tooltip).toMatch(explanation);
  });

  it("never names Always Feasting", () => {
    for (const risk of Risk.options) expect(riskLook(risk).tooltip).not.toMatch(/Always Feasting/i);
  });

  it("has a look for every risk a card can have", () => {
    for (const risk of Risk.options) expect(riskLook(risk).label).toBe(`${risk} risk`);
  });
});
