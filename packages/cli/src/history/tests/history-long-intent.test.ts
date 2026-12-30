import { expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

it("shows the first 2,000 characters of a longer intent, where the stream was opened and where it was planned", () => {
  const intent = `${"x".repeat(2_000)} It is done when a book is sold.`;
  const shown = `${"x".repeat(1_994)} [cut]`;
  const lines = historyLines(
    listed([
      { type: "StreamOpened", intent },
      { type: "StreamPlanned", intent, plan: [{ title: "a", instructions: "b" }] },
      { type: "StreamMerged", commit: COMMIT },
    ]),
  );
  expect(lines[0]?.endsWith(`stream opened by ana: ${shown}`)).toBe(true);
  expect(lines[1]?.endsWith(`: ${shown}`)).toBe(true);
});
