import { describe, expect, it } from "vitest";
import { freezeWithAllItHolds } from "../history-with-state.ts";

describe("a value that is frozen with all it holds", () => {
  it("is the value that was given, and no object in it can be changed, at any depth", () => {
    const step = { title: "Add the model", paths: ["src/model.ts"] };
    const event = { type: "StreamPlanned", plan: [step], forecast: null, part: undefined };
    expect(freezeWithAllItHolds(event)).toBe(event);
    expect([event, event.plan, step, step.paths].map((held) => Object.isFrozen(held))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(event).toEqual({
      type: "StreamPlanned",
      plan: [{ title: "Add the model", paths: ["src/model.ts"] }],
      forecast: null,
      part: undefined,
    });
  });

  it("holds nothing that can be changed when it was frozen already and what it holds was not", () => {
    const actor = { kind: "person", names: ["ana"] };
    const meta = Object.freeze({ actor });
    freezeWithAllItHolds(meta);
    expect(Object.isFrozen(actor)).toBe(true);
    expect(Object.isFrozen(actor.names)).toBe(true);
  });

  it.each([null, undefined, "a text", 7, true])("is given back as it is when it is %s", (value) => {
    expect(freezeWithAllItHolds(value)).toBe(value);
  });
});
