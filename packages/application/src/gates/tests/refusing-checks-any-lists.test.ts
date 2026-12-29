import { type GateOutcome, MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cutDetailToReportLength } from "../carry-out-gates.ts";
import { type RefusingCheck, shareDetailAmongRefusingChecks } from "../refusing-checks.ts";

const OPENING = "The mutation gate refused these lines of the change:";
const UNTOLD = /^(\d+) refused lines? (?:is|are) not told here, for want of room\.$/m;

type Entry = { readonly place: string; readonly wrong: string };
type Segment = { readonly entries: readonly Entry[]; readonly lines: readonly string[] };

const segmentOfNoise: fc.Arbitrary<Segment> = fc
  .array(
    fc.oneof(
      {
        weight: 6,
        arbitrary: fc.constantFrom("", "What to do.", "lib/cart.ts:12 failed", " at lib/cart.ts:12:3"),
      },
      { weight: 1, arbitrary: fc.integer({ min: 1, max: 3_000 }).map((length) => "y".repeat(length)) },
    ),
    { maxLength: 6 },
  )
  .map((lines) => ({ entries: [], lines }));

const entry: fc.Arbitrary<Entry> = fc.record({
  place: fc
    .tuple(
      fc.constantFrom("a", "ladder", "deep/in/a/folder/with-a-long-name"),
      fc.integer({ min: 1, max: 300 }),
    )
    .map(([path, line]) => `src/${path}.ts:${line}`),
  wrong: fc.constantFrom("", "`a < b` taken as true", "`a < b` taken as false", "`call();` left out"),
});

const segmentWithList = (maxLength: number): fc.Arbitrary<Segment> =>
  fc
    .tuple(
      fc.array(entry, { minLength: 1, maxLength, size: "max" }),
      fc.constantFrom(
        "",
        "Shard 5 of 16:",
        "[ELIFECYCLE] Command failed.",
        "##[error]Ended.",
        "lib/a.ts:1:2",
      ),
      fc.constantFrom("", "\r"),
    )
    .map(([entries, ending, lineEnd]) => ({
      entries,
      lines: [
        OPENING,
        ...entries.map(({ place, wrong }) => (wrong === "" ? place : `${place} ${wrong}`)),
        ending,
      ].map((line) => `${line}${lineEnd}`),
    }));

type GeneratedCheck = { readonly check: RefusingCheck; readonly entries: readonly Entry[] };

const checksOf = (segment: fc.Arbitrary<Segment>, maxLength: number): fc.Arbitrary<GeneratedCheck[]> =>
  fc.array(fc.array(segment, { maxLength: 4 }), { minLength: 1, maxLength, size: "max" }).map((outputs) =>
    outputs.map((segments, index) => ({
      check: {
        name: `check-${index + 10}`,
        heading: `The check check-${index + 10} refused.`,
        printed: segments.flatMap(({ lines }) => lines).join("\n"),
      },
      entries: segments.flatMap(({ entries }) => entries),
    })),
  );

const closingSentences = fc.array(
  fc.integer({ min: 1, max: 60 }).map((count) => `These checks never ended: ${"zip, ".repeat(count)}zip.`),
  { maxLength: 2 },
);

const checksSomeWithLists = fc
  .oneof(
    checksOf(fc.oneof(segmentOfNoise, segmentWithList(4)), 6),
    checksOf(fc.oneof(segmentOfNoise, segmentWithList(60)), 17),
  )
  .filter((generated) => generated.some(({ entries }) => entries.length > 0));

const detailOf = (generated: readonly GeneratedCheck[], closing: readonly string[]) =>
  shareDetailAmongRefusingChecks(
    generated.map(({ check }) => check),
    closing,
  );

describe("the detail of a refusal by any checks of which some list refused lines", () => {
  it("never passes the limit of a report, which cuts it no more, opens with the first heading and names every check", async () => {
    await fc.assert(
      fc.property(checksSomeWithLists, closingSentences, (generated, closing) => {
        const detail = detailOf(generated, closing);
        expect(detail.length).toBeLessThanOrEqual(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
        const refusal: GateOutcome = { kind: "failed", gate: "mutation", detail };
        expect(cutDetailToReportLength(refusal, MAX_REMOTE_REFUSAL_DETAIL_CHARS)).toStrictEqual(refusal);
        expect(detail.split("\n")[0]).toBe("The check check-10 refused.");
        for (const { check } of generated) expect(detail).toContain(check.name);
      }),
    );
  });

  it("tells no refused line twice, cuts no place, and counts each one that it leaves out", async () => {
    await fc.assert(
      fc.property(checksSomeWithLists, closingSentences, (generated, closing) => {
        const detail = detailOf(generated, closing);
        const refused = new Set(generated.flatMap(({ entries }) => entries.map(({ place }) => place)));
        const told = detail
          .split("\n")
          .map((line) => line.split(" ")[0] ?? "")
          .filter((word) => word.startsWith("src/"));
        expect(new Set(told).size).toBe(told.length);
        for (const place of told) expect(refused).toContain(place);
        expect(told.length + Number(UNTOLD.exec(detail)?.[1] ?? 0)).toBe(refused.size);
      }),
    );
  });

  it("says every wrong change that the lists describe at each line, whenever all of the detail fits", async () => {
    const fewChecks = checksOf(segmentWithList(4), 3).filter((generated) =>
      generated.some(({ entries }) => entries.length > 0),
    );
    await fc.assert(
      fc.property(fewChecks, (generated) => {
        const lines = detailOf(generated, []).split("\n");
        for (const { place, wrong } of generated.flatMap(({ entries }) => entries)) {
          const [told = "", ...others] = lines.filter((line) => line.split(" ")[0] === place);
          expect(others).toEqual([]);
          expect(told.split(wrong)).toHaveLength(wrong === "" ? told.length : 2);
        }
      }),
    );
  });
});

describe("the detail of a refusal by any checks of which none lists refused lines", () => {
  const textWithoutPlaces = (text: string) => text.replaceAll(/:(?=\d)/g, "-");

  it("takes the places that they printed for text like any other, and tells them where they were", async () => {
    const openingOfNothing: Segment = { entries: [], lines: [OPENING, "", "src/a.ts:1 `call();` left out"] };
    const segment = fc.oneof(
      segmentOfNoise,
      fc.constant(openingOfNothing),
      segmentWithList(20).map(({ lines }): Segment => ({ entries: [], lines: lines.slice(1) })),
    );
    await fc.assert(
      fc.property(checksOf(segment, 17), closingSentences, (generated, closing) => {
        const masked = generated.map(({ check, entries }) => ({
          check: { ...check, printed: textWithoutPlaces(check.printed) },
          entries,
        }));
        const detail = detailOf(generated, closing);
        expect(textWithoutPlaces(detail)).toBe(detailOf(masked, closing));
        const whole = generated.flatMap(({ check: { heading, printed } }) =>
          printed === "" ? [heading] : [heading, printed],
        );
        const wholeDetail = [...whole, ...closing].join("\n");
        if (wholeDetail.length <= MAX_REMOTE_REFUSAL_DETAIL_CHARS) expect(detail).toBe(wholeDetail);
      }),
    );
  });
});
