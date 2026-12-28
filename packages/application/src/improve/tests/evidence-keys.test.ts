import { InstantSchema, MS_PER_DAY, NO_USAGE, StreamIdSchema } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { measured, RESCUING } from "../../testing/measuring.ts";
import { open } from "../../testing/requests.ts";
import { failed, historyOfBodies, opened, parked, planned, refused, stored } from "../../testing/stored.ts";
import { evidenceOf } from "../evidence.ts";
import { KEY_MARK, readFactKey } from "../evidence-fact.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;

type Bodies = (readonly [number, unknown])[];

const factsOf = (...histories: StoredEvent[][]) => evidenceOf(TEST_PROJECT.id, histories, NOW).facts;
const ofKind = (kind: string, ...histories: StoredEvent[][]) =>
  factsOf(...histories).filter((fact) => fact.startsWith(`${kind}: `));

const onlyFactOf = (kind: string, stream: string, bodies: Bodies) => {
  const facts = ofKind(kind, historyOfBodies(stream, bodies));
  expect(facts).toHaveLength(1);
  return facts[0] ?? "";
};

const keyOfTroubleReadTwice = (kind: string, then: Bodies, later: Bodies, stream = "books") => {
  const before = onlyFactOf(kind, stream, then);
  const after = onlyFactOf(kind, stream, [...then, ...later]);
  expect(after).not.toBe(before);
  expect(readFactKey(after)).toBe(readFactKey(before));
  expect(before.startsWith(`${readFactKey(before)}${KEY_MARK}`)).toBe(true);
  return readFactKey(before);
};

const rescuedFrom = { kind: "gate_failed", gate: "tests", detail: "no" };
const conflict = { type: "StepRetryGranted", step: 0, attempt: 2, feedback: { kind: "conflict" } };
const flaky = (gate: string) =>
  [
    [SINCE + 1, { type: "GatesAskedAgain", purpose: "step", gate, detail: "late" }],
    [SINCE + 2, { type: "GatesPassed", purpose: "step" }],
  ] as const;
const review = (path: string, problem: string) => ({
  type: "ReviewRejected",
  round: 1,
  usage: NO_USAGE,
  findings: [{ path, problem, evidence: "The test fails." }],
});
const handedOn = {
  type: "StepRetryGranted",
  step: 0,
  attempt: 2,
  feedback: rescuedFrom,
  contender: 0,
  clean: true,
};
const rescued = {
  type: "StepRetryGranted",
  step: 0,
  attempt: 1,
  feedback: rescuedFrom,
  rescue: true,
};

describe("the key of a fact of what boros measured", () => {
  it("is the same when a park is counted again with other last words, and another for another stream or reason", () => {
    const first: Bodies = [
      [SINCE, opened],
      [SINCE + 1, parked("It clashed.", "conflict")],
    ];
    const key = keyOfTroubleReadTwice("parked", first, [
      [SINCE + 2, parked("It still clashes.", "conflict")],
    ]);
    expect(key).toBe("parked: books, conflict");
    expect(readFactKey(onlyFactOf("parked", "other", first))).toBe("parked: other, conflict");
    expect(
      readFactKey(
        onlyFactOf("parked", "books", [
          [SINCE, opened],
          [SINCE + 1, parked("No.")],
        ]),
      ),
    ).toBe("parked: books, attempts_exhausted");
  });

  it("names the gate that refused, whatever it said and however often, and the gate that changed its mind apart", () => {
    const tests: Bodies = [
      [SINCE, opened],
      [SINCE + 1, refused("tests", "1 failed")],
    ];
    expect(keyOfTroubleReadTwice("gate", tests, [[SINCE + 2, refused("tests", "2 failed")]])).toBe(
      "gate: tests",
    );
    expect(
      readFactKey(
        onlyFactOf("gate", "books", [
          [SINCE, opened],
          [SINCE + 1, refused("lint")],
        ]),
      ),
    ).toBe("gate: lint");
    const once: Bodies = [[SINCE, opened], ...flaky("lint")];
    const before = onlyFactOf("flaky", "books", once);
    const [after] = ofKind("flaky", historyOfBodies("books", once), historyOfBodies("maps", once));
    expect(after).not.toBe(before);
    expect(readFactKey(after ?? "")).toBe(readFactKey(before));
    expect(readFactKey(before)).toBe("flaky: lint");
    expect(readFactKey(onlyFactOf("flaky", "books", [[SINCE, opened], ...flaky("tests")]))).toBe(
      "flaky: tests",
    );
  });

  it("names the file of a finding, whatever was found in it and how often", () => {
    const first: Bodies = [
      [SINCE, opened],
      [SINCE + 1, review("src/a.ts", "It is wrong.")],
    ];
    expect(
      keyOfTroubleReadTwice("review", first, [[SINCE + 2, review("src/a.ts", "It is still wrong.")]]),
    ).toBe("review: src/a.ts");
    expect(
      readFactKey(
        onlyFactOf("review", "books", [
          [SINCE, opened],
          [SINCE + 1, review("src/b.ts", "No.")],
        ]),
      ),
    ).toBe("review: src/b.ts");
  });

  it("names the stream of the ladder, of a long stream and of one that boros asked for, wherever they are now", () => {
    const climbed: Bodies = [
      [SINCE, opened],
      [SINCE + 1, rescued],
    ];
    expect(keyOfTroubleReadTwice("ladder", climbed, [[SINCE + 2, handedOn]])).toBe("ladder: books");
    expect(readFactKey(onlyFactOf("ladder", "maps", climbed))).toBe("ladder: maps");

    const runs: Bodies = [
      [SINCE, planned()],
      ...[1, 2, 3, 4].map((n): [number, unknown] => [SINCE + n, failed]),
    ];
    expect(keyOfTroubleReadTwice("long", runs, [[SINCE + 5, failed]])).toBe("long: books");
    expect(readFactKey(onlyFactOf("long", "maps", runs))).toBe("long: maps");

    const own = (stream: string, ...later: unknown[]) =>
      [opened, ...later].map((body, index) => stored(stream, index + 1, SINCE + index, body, true));
    const [queued] = ofKind("own", own("improve-lint"));
    const [cancelled] = ofKind("own", own("improve-lint", parked("Cancelled.", "cancelled")));
    expect(cancelled).not.toBe(queued);
    expect(readFactKey(cancelled ?? "")).toBe(readFactKey(queued ?? ""));
    expect(readFactKey(queued ?? "")).toBe("own: improve-lint");
    expect(ofKind("own", own("improve-tests")).map(readFactKey)).toEqual(["own: improve-tests"]);
  });

  it("names what was done again, the words of a run or the clash, however often it was", () => {
    const ran: Bodies = [
      [SINCE, planned()],
      [SINCE + 1, failed],
    ];
    const words = keyOfTroubleReadTwice("again", ran, [[SINCE + 2, failed]]);
    expect(words).toBe("again: a run ended without its work: It gave up.");
    const other = onlyFactOf("again", "books", [
      [SINCE, planned()],
      [SINCE + 1, { ...failed, why: "It broke." }],
    ]);
    expect(readFactKey(other)).toBe("again: a run ended without its work: It broke.");
    const clash = keyOfTroubleReadTwice(
      "again",
      [
        [SINCE, opened],
        [SINCE + 1, conflict],
      ],
      [[SINCE + 2, conflict]],
    );
    expect(clash).toBe("again: a stream met other work in the trunk and was put on top of it");
  });

  it("says which of the numbers a line is, whatever they count", async () => {
    const app = testApplication({ policy: RESCUING, clock: handClock(SINCE) });
    app.world.onChange = () => ({ paths: ["package.json"], lines: 1 });
    await open(app, StreamIdSchema.parse("good"));
    await runUntilIdle(app);
    const before = (await measured(app)).facts.filter((fact) => fact.startsWith("numbers: "));
    await open(app, StreamIdSchema.parse("fine"));
    await runUntilIdle(app);
    const after = (await measured(app)).facts.filter((fact) => fact.startsWith("numbers: "));
    expect(after).not.toEqual(before);
    expect(after.map(readFactKey)).toEqual(before.map(readFactKey));
    expect(before.map(readFactKey)).toEqual([
      "numbers: streams",
      "numbers: time to the trunk",
      "numbers: steps",
      "numbers: readings",
    ]);
  });

  it("holds the stream and what its planner took for granted, of which nothing moves", () => {
    const taken = historyOfBodies("books", [
      [SINCE, planned(["Prices are in cents.", "One author per book."])],
      [SINCE + 1, parked("No.")],
    ]);
    expect(ofKind("assumed", taken).map(readFactKey)).toEqual([
      "assumed: books: Prices are in cents.",
      "assumed: books: One author per book.",
    ]);
  });

  it("is cut the same at every look when its subject is too long to leave room, and the line keeps its mark", () => {
    const path = `src/${"a".repeat(393)}.ts`;
    const first: Bodies = [
      [SINCE, opened],
      [SINCE + 1, review(path, "It is wrong.")],
    ];
    const key = keyOfTroubleReadTwice("review", first, [[SINCE + 2, review(path, "It is still wrong.")]]);
    const line = onlyFactOf("review", "books", first);
    expect(key.endsWith("aaa [cut]")).toBe(true);
    expect(line.startsWith(`${key}${KEY_MARK}1 finding in 1 stream.`)).toBe(true);
    expect(line).toHaveLength(300);
  });

  it("holds the words of a run whole, cut once where they are said", () => {
    const why = "w".repeat(400);
    const again = onlyFactOf("again", "books", [
      [SINCE, planned()],
      [SINCE + 1, { ...failed, why }],
    ]);
    expect(readFactKey(again)).toBe(`again: a run ended without its work: ${"w".repeat(154)} [cut]`);
  });

  it("is the whole line of a fact written before keys, which has no mark", () => {
    const old = "gate: tests refused work 2 times in 1 stream. The last time: 1 failed";
    expect(readFactKey(old)).toBe(old);
  });
});

const freeTextHoldingTheMark = fc.string({
  unit: fc.constantFrom(..."ab»> :\n\t-"),
  minLength: 1,
  maxLength: 40,
});
const keyAsWritten = (key: string) => key.replaceAll(KEY_MARK.trim(), ">").replaceAll(/\s+/g, " ").trim();

describe("the key of a fact whose subject is free text", () => {
  it("reads back as it was written, holds no mark, and stays the same when the fact is told again", async () => {
    await fc.assert(
      fc.property(freeTextHoldingTheMark, (text) => {
        const kinds: [string, string, Bodies, Bodies][] = [
          [
            "gate",
            `gate: ${text}`,
            [
              [SINCE, opened],
              [SINCE + 1, refused(text, "a")],
            ],
            [[SINCE + 2, refused(text, "b")]],
          ],
          [
            "review",
            `review: ${text}`,
            [
              [SINCE, opened],
              [SINCE + 1, review(text, "a")],
            ],
            [[SINCE + 2, review(text, "b")]],
          ],
          [
            "again",
            `again: a run ended without its work: ${text}`,
            [
              [SINCE, planned()],
              [SINCE + 1, { ...failed, why: text }],
            ],
            [[SINCE + 2, { ...failed, why: text }]],
          ],
        ];
        for (const [kind, key, then, later] of kinds) {
          const read = keyOfTroubleReadTwice(kind, then, later);
          expect(read).toBe(keyAsWritten(key));
          expect(read).not.toContain(KEY_MARK.trim());
        }
      }),
    );
  });
});
