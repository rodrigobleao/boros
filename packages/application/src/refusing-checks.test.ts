import { type GateOutcome, MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cutDetailToReportLength } from "./carry-out-gates.ts";
import {
  LEAST_USEFUL_SHARE_CHARS,
  type RefusingCheck,
  shareDetailAmongRefusingChecks,
} from "./refusing-checks.ts";

const CUT_START = "[the start of the output is not shown]\n";

const refusing = (name: string, printed = ""): RefusingCheck => ({
  name,
  heading: `The check ${name} refused.`,
  printed,
});

describe("the detail of a refusal by one check", () => {
  it("is its heading, all that is kept of what it printed and the closing sentences, however long", () => {
    const printed = `${"x".repeat(6_000)}\nexpected 2, got 3\n`;
    const names = "audit, ".repeat(400);
    expect(shareDetailAmongRefusingChecks([refusing("verify", printed)], [names, "The end."])).toBe(
      `The check verify refused.\n${printed}\n${names}\nThe end.`,
    );
  });

  it("is its heading alone when nothing is known of what it printed", () => {
    expect(shareDetailAmongRefusingChecks([refusing("verify")], [])).toBe("The check verify refused.");
  });
});

describe("the detail of a refusal by several checks", () => {
  it("gives each check whole, in the order they came, when all of it fits to the last character", () => {
    const checks = [
      refusing("static", "too long a file"),
      refusing("audit"),
      refusing("verify", "1 failed\n"),
    ];
    const told =
      "The check static refused.\ntoo long a file\nThe check audit refused.\nThe check verify refused.\n1 failed\n\n";
    const closing = "z".repeat(MAX_GATE_DETAIL_CHARS - told.length);

    expect(shareDetailAmongRefusingChecks(checks, [closing])).toBe(`${told}${closing}`);
    expect(shareDetailAmongRefusingChecks(checks, [`${closing}z`])).toBe(`${told}${"z".repeat(594)} [cut]`);
  });

  it.each(["first", "last"])(
    "leaves a short end whole, and gives the room that it does not use to the long one that comes %s",
    (place) => {
      const long = refusing("build", `${"x".repeat(9_000)}the last words`);
      const short = refusing("audit", "a key was found\n");
      const isLongFirst = place === "first";
      const detail = shareDetailAmongRefusingChecks(isLongFirst ? [long, short] : [short, long], []);

      const toldOfShort = "The check audit refused.\na key was found\n";
      const charsOfLong = MAX_GATE_DETAIL_CHARS - `${toldOfShort}\n`.length;
      const opening = `The check build refused.\n${CUT_START}`;
      const filler = "x".repeat(charsOfLong - `${opening}the last words`.length);
      const toldOfLong = `${opening}${filler}the last words`;
      expect(detail).toBe(isLongFirst ? `${toldOfLong}\n${toldOfShort}` : `${toldOfShort}\n${toldOfLong}`);
      expect(detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
    },
  );

  it("cuts two long ends to the same length, and leaves whole one that is exactly as long as its share", () => {
    const headings = "The check a refused.\n\nThe check b refused.\n".length;
    const room = MAX_GATE_DETAIL_CHARS - headings;
    const half = Math.floor(room / 2);
    expect(room - 2 * half).toBe(1);

    const cut = `${CUT_START}${"y".repeat(half - CUT_START.length)}`;
    const long = "y".repeat(half + 1);
    expect(shareDetailAmongRefusingChecks([refusing("a", long), refusing("b", long)], [])).toBe(
      `The check a refused.\n${cut}\nThe check b refused.\n${cut}`,
    );
    const exact = "x".repeat(half);
    const longer = "y".repeat(half + 2);
    expect(shareDetailAmongRefusingChecks([refusing("a", exact), refusing("b", longer)], [])).toBe(
      `The check a refused.\n${exact}\nThe check b refused.\n${cut}y`,
    );
  });

  it("leaves whole an end that is exactly as long as the share at which the end of another is cut", () => {
    const headings = "The check a refused.\n\nThe check bb refused.\n".length;
    const half = (MAX_GATE_DETAIL_CHARS - headings) / 2;
    expect(Number.isInteger(half)).toBe(true);

    const exact = "x".repeat(half);
    const long = "y".repeat(half + 1);
    const cut = `${CUT_START}${"y".repeat(half - CUT_START.length)}`;
    const detail = shareDetailAmongRefusingChecks([refusing("a", exact), refusing("bb", long)], []);
    expect(detail).toBe(`The check a refused.\n${exact}\nThe check bb refused.\n${cut}`);
    expect(detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });

  it("gives the end of each of the four shards of a mutation gate and of the check that sums them up", () => {
    const seen = "https://github.com/a-longer-name/of-a-repository/actions/runs/20512345678/job/58912345678";
    const checks = ["mutation", ...[1, 2, 3, 4].map((shard) => `mutation shard ${shard}`)].map((name) => ({
      name,
      heading: `The check ${name} at the remote ended as failure. ${seen}\nThe end of what it printed:`,
      printed: `${"a line of the log\n".repeat(300)}price.ts:12: no test of ${name} failed\n##[error]Process completed with exit code 1.\n`,
    }));

    const detail = shareDetailAmongRefusingChecks(checks, []);
    for (const { name, heading } of checks) {
      expect(detail).toContain(`${heading}\n${CUT_START}`);
      expect(detail).toContain(
        `price.ts:12: no test of ${name} failed\n##[error]Process completed with exit code 1.\n`,
      );
    }
    expect(detail).not.toContain("refused the work too");
  });

  it("gives the ends of the first ones and names the rest, when there are too many for each to have a useful share", () => {
    const names = Array.from({ length: 12 }, (_, index) => `check-${index + 10}`);
    const long = "x".repeat(3_000);
    const detail = shareDetailAmongRefusingChecks(
      names.map((name) => refusing(name, `${long}the end of ${name}`)),
      ["These checks never ended: zip."],
    );

    const lines = detail.split("\n");
    const told = lines.filter((line) => line.startsWith("The check "));
    expect(told).toEqual(names.slice(0, 8).map((name) => `The check ${name} refused.`));
    for (const name of names.slice(0, 8)) expect(detail).toContain(`xthe end of ${name}\n`);
    expect(lines.slice(-2)).toEqual([
      "These checks refused the work too: check-18, check-19, check-20, check-21.",
      "These checks never ended: zip.",
    ]);
    expect(detail.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
  });

  it("tells a check with its end as long as its share is the least useful one, and only names it with one character less", () => {
    const long = "x".repeat(3_000);
    const fixed = "The check a refused.\n\nThe check b refused.\n\n".length;
    const heading = (chars: number) => `The check a refused.${"h".repeat(chars)}`;
    const spare = MAX_GATE_DETAIL_CHARS - fixed - 2 * LEAST_USEFUL_SHARE_CHARS;
    const closing = (chars: number) => ["c".repeat(chars)];
    const detailWith = (chars: number) =>
      shareDetailAmongRefusingChecks(
        [{ ...refusing("a", long), heading: heading(chars) }, refusing("b", long)],
        closing(600),
      );

    const least = detailWith(spare - 600);
    expect(least).toContain(`\nThe check b refused.\n${CUT_START}x`);
    expect(least).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(detailWith(spare - 599)).toContain("\nThese checks refused the work too: b.\n");
  });

  it("cuts, with a mark, the sentence that names the rest when it does not fit, and leaves the one after it whole", () => {
    const names = Array.from({ length: 200 }, (_, index) => `a-check-without-a-log-${index}`);
    const detail = shareDetailAmongRefusingChecks(
      names.map((name) => refusing(name)),
      ["These checks never ended: zip."],
    );

    const [named = "", last] = detail.split("\n").slice(-2);
    expect(named).toMatch(/^These checks refused the work too: a-check-without-a-log-\d+, .* \[cut\]$/);
    expect(named).toHaveLength(600 - "These checks never ended: zip.".length);
    expect(last).toBe("These checks never ended: zip.");
    expect(detail.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
  });

  it("cuts a heading only when it would take more than half of the room, and tells the end below it still", () => {
    const long = (name: string) => ({
      ...refusing(name, `${"x".repeat(3_000)}the end of it`),
      heading: name.repeat(1_000),
    });
    const other = refusing("verify", "1 failed");
    const whole = shareDetailAmongRefusingChecks([long("a"), other], []);
    expect(whole.startsWith(`${"a".repeat(1_000)}\n${CUT_START}x`)).toBe(true);

    const cut = shareDetailAmongRefusingChecks([long("ab"), other], []);
    expect(cut.startsWith(`${"ab".repeat(497)} [cut]\n${CUT_START}x`)).toBe(true);
    expect(cut).toContain("xthe end of it\n");
    expect(cut).toHaveLength(MAX_GATE_DETAIL_CHARS);
  });
});

const nameOfCheck = fc.oneof(
  { weight: 6, arbitrary: fc.stringMatching(/^[a-z]{1,12}( \([a-z]{1,8}\))?$/) },
  { weight: 1, arbitrary: fc.integer({ min: 100, max: 900 }).map((length) => "n".repeat(length)) },
);

const printedByCheck = fc.oneof(
  { weight: 1, arbitrary: fc.constant("") },
  {
    weight: 4,
    arbitrary: fc
      .array(fc.constantFrom("word", "é", "😀", "\n", " ", "price.ts:12"), { minLength: 1, maxLength: 40 })
      .map((pieces) => pieces.join("")),
  },
  { weight: 2, arbitrary: fc.integer({ min: 300, max: 1_200 }).map((length) => "ab\n".repeat(length)) },
  { weight: 2, arbitrary: fc.integer({ min: 1, max: 1_200 }).map((length) => "y".repeat(length)) },
);

const checksThatRefused = (maxLength: number) =>
  fc
    .array(fc.tuple(nameOfCheck, printedByCheck), { minLength: 2, maxLength })
    .map((given) => given.map(([name, printed], index) => refusing(`${index}-${name}`, printed)));

const closingSentences = fc.array(
  fc.integer({ min: 1, max: 120 }).map((count) => `These checks never ended: ${"zip, ".repeat(count)}zip.`),
  { maxLength: 2 },
);

function endsToldIn(detail: string, checks: readonly RefusingCheck[]) {
  const blocks = detail
    .split(/\n(?=The check |These checks )/)
    .filter((block) => block.startsWith("The check "));
  return blocks.map((block, index) => {
    const check = checks[index];
    if (check === undefined) throw new Error("More checks are told than refused.");
    const [heading] = block.split("\n", 1);
    return { check, heading, end: block.slice(check.heading.length + 1) };
  });
}

describe("the detail of a refusal by any checks, whatever their names, their ends and how many they are", () => {
  it("never passes the limit of a report, opens with the heading of the first check, and is cut no more by the report", async () => {
    await fc.assert(
      fc.property(checksThatRefused(40), closingSentences, (checks, closing) => {
        const detail = shareDetailAmongRefusingChecks(checks, closing);
        expect(detail.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
        expect(detail.split("\n")[0]).toBe(checks[0]?.heading);
        const refusal: GateOutcome = { kind: "failed", gate: "verify", detail };
        expect(cutDetailToReportLength(refusal)).toBe(refusal);
      }),
    );
  });

  it("never passes the limit with names of any length either", async () => {
    const longNames = fc.array(fc.integer({ min: 1, max: 5_000 }), { minLength: 2, maxLength: 12 });
    await fc.assert(
      fc.property(longNames, printedByCheck, closingSentences, (lengths, printed, closing) => {
        const checks = lengths.map((length) => refusing("n".repeat(length), printed));
        const detail = shareDetailAmongRefusingChecks(checks, closing);
        expect(detail.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
        expect(detail.startsWith("The check n")).toBe(true);
      }),
    );
  });

  it("tells the first checks by their headings, each with all that it printed or a mark and its last characters", async () => {
    await fc.assert(
      fc.property(checksThatRefused(40), closingSentences, (checks, closing) => {
        const told = endsToldIn(shareDetailAmongRefusingChecks(checks, closing), checks);
        expect(told.length).toBeGreaterThan(0);
        for (const { check, heading, end } of told) {
          expect(heading).toBe(check.heading);
          if (end === check.printed) continue;
          expect(end.startsWith(CUT_START)).toBe(true);
          const kept = end.slice(CUT_START.length);
          expect(kept.length).toBeGreaterThanOrEqual(LEAST_USEFUL_SHARE_CHARS - CUT_START.length);
          expect(check.printed.endsWith(kept)).toBe(true);
        }
      }),
    );
  });

  it("leaves whole an end that fits in its equal share, whatever the others printed", async () => {
    await fc.assert(
      fc.property(checksThatRefused(6), (checks) => {
        const withoutEnds = checks.reduce((sum, { heading }) => sum + `${heading}\n\n`.length, 0);
        const equalShare = Math.floor((MAX_GATE_DETAIL_CHARS - withoutEnds) / checks.length);
        fc.pre(equalShare >= LEAST_USEFUL_SHARE_CHARS);
        const told = endsToldIn(shareDetailAmongRefusingChecks(checks, []), checks);
        expect(told).toHaveLength(checks.length);
        for (const { check, end } of told) {
          if (check.printed.length <= equalShare) expect(end).toBe(check.printed);
        }
      }),
    );
  });
});
