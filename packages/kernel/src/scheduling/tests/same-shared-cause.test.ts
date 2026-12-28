import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { streamId } from "../../testing/arbitraries.ts";
import { gatesCouldNotRun } from "../../testing/logs-of-project.ts";
import { isFailureOfSharedCause, isSameSharedCause, type SharedCause } from "../shared-cause.ts";

const printedIn = (stream: string, pid: number) =>
  `exit code 134\n[${pid}] abort in /ws/${stream}\n\nTrace:\n  at 0x${pid}ff`;

function causePrintedBy(printedBy: string, chosen: Partial<SharedCause> = {}): SharedCause {
  const streams = [StreamIdSchema.parse("earlier"), StreamIdSchema.parse(printedBy)] as const;
  return { gate: "rules", firstLines: printedIn(printedBy, 71), streams, ...chosen };
}

describe("two causes that each kept two streams from running", () => {
  it("are the same when they name one command and begin alike, but for the stream that printed it, numbers and addresses", () => {
    const ofMaps = causePrintedBy("maps");
    const ofNotes = causePrintedBy("notes", { firstLines: printedIn("notes", 4_052) });
    expect(isSameSharedCause(ofMaps, ofNotes)).toBe(true);
    expect(isSameSharedCause(ofNotes, ofMaps)).toBe(true);
  });

  it.each<{ when: string; other: Partial<SharedCause> }>([
    { when: "they are of two commands", other: { gate: "lint" } },
    { when: "the command ended otherwise", other: { firstLines: "exit code 137\nabort in /ws/maps" } },
    { when: "a line says something else", other: { firstLines: `${printedIn("maps", 71)} again` } },
  ])("are two when $when", ({ other }) => {
    expect(isSameSharedCause(causePrintedBy("maps"), causePrintedBy("maps", other))).toBe(false);
    expect(isSameSharedCause(causePrintedBy("maps", other), causePrintedBy("maps"))).toBe(false);
  });

  it("are told as the failure that made one of them is told of the other, whichever is asked first", async () => {
    const seen = { same: 0, another: 0 };
    const line = fc.constantFrom("exit code 134", "exit code 137", "abort", "killed 12", "killed 13");
    const cause = fc
      .record({
        gate: fc.constantFrom("rules", "rules", "lint"),
        lines: fc.array(line, { minLength: 1, maxLength: 2 }),
        streams: fc.tuple(streamId, streamId),
      })
      .map(({ gate, lines, streams }): SharedCause => ({ gate, firstLines: lines.join("\n"), streams }));
    await fc.assert(
      fc.property(cause, cause, (one, other) => {
        const { stream, body } = gatesCouldNotRun(one.streams[1], one.gate, one.firstLines);
        const isSame = isSameSharedCause(one, other);
        expect(isSame).toBe(isFailureOfSharedCause({ body, meta: { stream } }, other));
        expect(isSame).toBe(isSameSharedCause(other, one));
        seen[isSame ? "same" : "another"] += 1;
      }),
      { numRuns: 500 },
    );
    expect(seen.same).toBeGreaterThan(0);
    expect(seen.another).toBeGreaterThan(0);
  });
});
