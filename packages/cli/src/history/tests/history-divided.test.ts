import { describe, expect, it } from "vitest";
import { FIRST_MS, listed, STEP_MS } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

describe("the line of the history for a stream that was divided", () => {
  it("says that a stream was divided and names its parts, in order, with nothing after them", () => {
    const [line, ...more] = historyLines(
      listed([{ type: "StreamDivided", parts: ["sell-books-1", "sell-books-2", "sell-books-3"] }]),
    );
    expect(line).toBe(
      `${new Date(FIRST_MS + STEP_MS).toISOString()}  stream divided in 3 parts: sell-books-1; sell-books-2; sell-books-3`,
    );
    expect(more).toEqual([]);
  });
});
