import { expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

it.each(["step", "change", "integration"])(
  "tells in one line that the checks at the remote were sent for the %s, at which commit and in which round",
  (purpose) => {
    const sent = { type: "ChecksSent", purpose, commit: COMMIT, round: "search-box-effect-04" };
    expect(historyLines(listed([sent]))).toEqual([
      expect.stringMatching(
        new RegExp(
          `Z {2}the checks at the remote were sent \\(${purpose}\\) at 0123456789, round search-box-effect-04$`,
        ),
      ),
    ]);
  },
);

it("still names who cancelled a stream whose checks were sent just before", () => {
  const sent = { type: "ChecksSent", purpose: "step", commit: COMMIT, round: "search-box-effect-04" };
  const parked = { type: "StreamParked", reason: "cancelled", detail: "Not now." };
  const [, withSent] = historyLines(listed([sent, parked]));
  const [alone] = historyLines(listed([parked]));
  const withoutInstant = (line: string | undefined) => line?.split("Z  ").at(1);
  expect(withoutInstant(withSent)).toBeDefined();
  expect(withoutInstant(withSent)).toBe(withoutInstant(alone));
});
