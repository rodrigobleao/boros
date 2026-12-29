import { MAX_ENDING_CHARS } from "@boros/application";
import { MARK_OF_PRINTED_KEY, PRINTED_KEY } from "@boros/application/testing";
import { expect, it } from "vitest";
import { RunObserver } from "../observer.ts";
import { LIMITS } from "../testing/observe.ts";

const PLACES_OF_KEY_CHARS = [0, MAX_ENDING_CHARS - 60];

it("says why Claude Code did not start with a mark in place of a line that holds a key, wherever it is cut", () => {
  for (const place of PLACES_OF_KEY_CHARS) {
    const observer = new RunObserver(undefined, 0, LIMITS, "write");
    observer.broke(`${".".repeat(place)} ${PRINTED_KEY}`);
    expect(observer.report(1).ending).toEqual({
      kind: "postponed",
      why: `Claude Code could not be started: ${MARK_OF_PRINTED_KEY}`,
      unopened: true,
    });
  }
});
