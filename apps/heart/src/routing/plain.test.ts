import { AiHealth } from "@boros/shared";
import { expect, it } from "vitest";
import { AVAILABILITY_CAUSES } from "../runtimes/types";
import { explainHealth } from "./plain";

it("explains every health state and rest cause with an action", () => {
  for (const state of AiHealth.shape.state.options) {
    for (const cause of [null, ...AVAILABILITY_CAUSES]) {
      const restingUntil = state === "resting" ? "2099-01-01T14:05:00.000Z" : null;
      const { plain, action } = explainHealth({ state, restingUntil }, cause);
      expect(plain).toMatch(/\w+.*\.$/);
      expect(action).toMatch(/\w/);
      if (restingUntil) expect(plain).toContain("14:05");
    }
  }
});
