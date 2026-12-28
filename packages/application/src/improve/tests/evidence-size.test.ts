import { InstantSchema, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { TEST_PROJECT } from "../../testing/fakes.ts";
import {
  failed,
  historyOfBodies,
  opened,
  parked,
  planned,
  refused,
  rejected,
  rescued,
  stored,
} from "../../testing/stored.ts";
import { evidenceOf, MAX_EVIDENCE_CHARS } from "../evidence.ts";

const NOW = InstantSchema.parse(30 * MS_PER_DAY + 5_000);
const SINCE = 23 * MS_PER_DAY;
const HEADING = "What boros measured in the work of the project shop in the last 7 days, one fact a line:";

/** So many streams, each named after a letter and its number, each with the events that a test gives it. */
const many = (letter: string, count: number, events: (name: string) => (readonly [number, unknown])[]) =>
  Array.from({ length: count }, (_, index) => {
    const name = `${letter}${String(index).padStart(2, "0")}`;
    return historyOfBodies(name, events(name));
  });

describe("the shares of the kinds of fact", () => {
  it("hold each kind to what is its own when every kind has more to tell than fits", () => {
    const long = "y".repeat(290);
    const troubled = historyOfBodies("p99", [
      [SINCE, planned(Array.from({ length: 8 }, (_, n) => `${n} ${long}`))],
      [SINCE, parked("No.")],
    ]);
    const gates = Array.from({ length: 40 }, (_, n): [number, unknown] => [
      SINCE + n,
      refused(`gate-${n}`, "d".repeat(100)),
    ]);
    const findings = Array.from({ length: 40 }, (_, n) => ({
      path: `src/file-${n}.ts`,
      problem: "p".repeat(100),
      evidence: "e",
    }));
    const reviews = [0, 10, 20, 30].map((from): [number, unknown] => [
      SINCE,
      { type: "ReviewRejected", round: 1, usage: NO_USAGE, findings: findings.slice(from, from + 10) },
    ]);
    const histories = [
      troubled,
      ...many("p", 30, () => [
        [SINCE, opened],
        [SINCE, parked("d".repeat(100))],
      ]),
      historyOfBodies("checked", [[SINCE, opened], ...gates]),
      historyOfBodies("read", [[SINCE, opened], ...reviews]),
      ...many("r", 20, () => [
        [SINCE, opened],
        [SINCE, rescued],
      ]),
      ...many("l", 15, (name) => [
        [SINCE, planned()],
        ...[1, 2, 3, 4].map((n): [number, unknown] => [SINCE + n, { ...failed, why: `${name} gave up.` }]),
      ]),
      ...many("i", 12, (_name) => [[SINCE, opened]]).map((history) =>
        history.map((event) => stored(event.meta.stream, 1, SINCE, opened, true)),
      ),
    ];
    const { facts, text } = evidenceOf(TEST_PROJECT.id, histories, NOW);
    const count = (kind: string) => facts.filter((fact) => fact.startsWith(`${kind}: `)).length;

    expect(text.length).toBeLessThanOrEqual(MAX_EVIDENCE_CHARS);
    expect(
      Object.fromEntries(
        ["parked", "gate", "review", "ladder", "long", "again", "own", "numbers", "assumed"].map((kind) => [
          kind,
          count(kind),
        ]),
      ),
    ).toEqual({
      parked: 5,
      gate: 8,
      review: 8,
      ladder: 6,
      long: 6,
      again: 6,
      own: 6,
      numbers: 3,
      assumed: 2,
    });
  });
});

describe("the size of what boros measured", () => {
  /** Ninety-six parked streams, of which the one parked last says so many characters, and one of every other kind. */
  const crowded = (last: number, others: StoredEvent[][] = []) => {
    const parks = Array.from({ length: 96 }, (_, index) => {
      const said = index === 95 ? "d".repeat(last) : "d".repeat(20);
      return historyOfBodies(`p${String(index).padStart(2, "0")}`, [
        [SINCE, opened],
        [SINCE + 1 + index, parked(said)],
      ]);
    });
    return evidenceOf(TEST_PROJECT.id, [...parks, ...others], NOW);
  };

  it("is never passed, to the last character: what does not fit is left out, and counted in a last line", () => {
    const short = crowded(20);
    const room = MAX_EVIDENCE_CHARS - short.text.length;
    expect(room).toBeGreaterThanOrEqual(0);
    expect(room).toBeLessThan(79);
    expect(short.text.split("\n").at(-1)).toBe(`(${99 - short.facts.length} more facts did not fit)`);

    const full = crowded(20 + room);
    expect(full.text).toHaveLength(MAX_EVIDENCE_CHARS);
    expect(full.facts).toHaveLength(short.facts.length);
    expect(full.text).toBe(
      [
        HEADING,
        ...full.facts.map((fact) => `- ${fact}`),
        `(${99 - full.facts.length} more facts did not fit)`,
      ].join("\n"),
    );

    const over = crowded(21 + room);
    expect(over.facts).toHaveLength(full.facts.length - 1);
    expect(over.text.length).toBeLessThanOrEqual(MAX_EVIDENCE_CHARS);
    expect(over.signals).toBe(96);
  });

  it("keeps room for every kind when one kind alone would fill it", () => {
    const others = [
      historyOfBodies("books", [
        [SINCE, planned(["Books are small."])],
        [SINCE, refused("tests")],
        [SINCE, rejected("a.ts")],
        [SINCE, rescued],
      ]),
      [stored("improve-lint", 1, SINCE, opened, true)],
    ];
    const { facts, text } = crowded(20, others);
    const kinds = [...new Set(facts.map((fact) => fact.slice(0, fact.indexOf(":"))))];

    expect(kinds).toEqual(["parked", "gate", "review", "ladder", "own", "numbers", "assumed"]);
    expect(text.length).toBeLessThanOrEqual(MAX_EVIDENCE_CHARS);
    expect(text.split("\n").at(-1)).toMatch(/^\(\d+ more facts did not fit\)$/);
    expect(facts[0]).toBe(`parked: p95, attempts_exhausted » 1 time. The last time: ${"d".repeat(20)}`);
  });
});
