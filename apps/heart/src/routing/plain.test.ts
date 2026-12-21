import { AiHealth } from "@boros/shared";
import { expect, it } from "vitest";
import { AVAILABILITY_CAUSES } from "../runtimes/types";
import { explainHealth, explainSetup } from "./plain";

it("directs users to the AI page to enable a runtime", () => {
  const instruction = "Enable the runtime on the AI page.";
  const { setup, nextStep } = explainSetup({ installed: true, login: "ok", isolated: true, enabled: false });

  expect(setup).toContainEqual({ step: "enable", done: false, action: instruction });
  expect(nextStep).toBe(instruction);
  expect(explainHealth({ state: "disabled", restingUntil: null }, null).action).toBe(instruction);
});

it("explains every health state and rest cause with an action", () => {
  for (const state of AiHealth.shape.state.options) {
    for (const cause of [null, ...AVAILABILITY_CAUSES]) {
      const restingUntil = state === "resting" ? "2099-01-01T14:05:00.000Z" : null;
      const { plain, action } = explainHealth({ state, restingUntil }, cause);
      expect(plain).toMatch(/\w+.*\.$/);
      expect(action).toMatch(/\w/);
      if (restingUntil) expect(plain).toMatch(/It rests until .+ at \d\d:\d\d\.$/);
      expect(plain).not.toMatch(/UTC|T\d\d:\d\d/);
    }
  }
});
