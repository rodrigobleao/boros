import { MAX_REMOTE_REFUSAL_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  checkThatPrinted,
  countRoomLeftBeside,
  joinLines,
  OPENING_OF_LIST,
  OPENING_OF_REST_OF_FIRST,
  sentenceNamingOthersWithLists,
} from "../../testing/refusals-with-lists.ts";
import { LEAST_USEFUL_SHARE_CHARS, shareDetailAmongRefusingChecks } from "../refusing-checks.ts";

const CUT_START = "[the start of the output is not shown]\n";

const xs = (length: number) => "x".repeat(length);

describe("a detail with refused lines that fits to the last character", () => {
  it("leaves whole a long heading and long closing sentences, which are cut with one character more", () => {
    const heading = "h".repeat(1_100);
    const closing = "z".repeat(700);
    const opened = [heading, OPENING_OF_LIST, "src/a.ts:1 one", OPENING_OF_REST_OF_FIRST];
    const rest = xs(countRoomLeftBeside(...opened, "", closing));
    const detailWith = (printed: string) =>
      shareDetailAmongRefusingChecks(
        [{ ...checkThatPrinted("mutation", printed, OPENING_OF_LIST, "src/a.ts:1 one"), heading }],
        [closing],
      );

    expect(detailWith(rest)).toBe(joinLines(...opened, rest, closing));
    expect(detailWith(rest)).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(detailWith(`${rest}x`)).toBe(
      joinLines(
        `${"h".repeat(994)} [cut]`,
        ...[
          OPENING_OF_LIST,
          "src/a.ts:1 one",
          OPENING_OF_REST_OF_FIRST,
          `${rest}x`,
          `${"z".repeat(594)} [cut]`,
        ],
      ),
    );
  });
});

describe("what gives way in the detail when the refused lines and the ends do not all fit", () => {
  const heading = "The check mutation refused.";

  it("is first what is wrong at the last lines, from one character too many on", () => {
    const told = [heading, OPENING_OF_LIST, "src/a.ts:1 one", "src/b.ts:2 ", "src/c.ts:3 three"];
    const filling = xs(countRoomLeftBeside(...told));
    const detailWith = (wrong: string) =>
      shareDetailAmongRefusingChecks(
        [
          checkThatPrinted(
            "mutation",
            OPENING_OF_LIST,
            "src/a.ts:1 one",
            `src/b.ts:2 ${wrong}`,
            "src/c.ts:3 three",
          ),
        ],
        [],
      );

    const exact = detailWith(filling);
    expect(exact).toBe(
      joinLines(heading, OPENING_OF_LIST, "src/a.ts:1 one", `src/b.ts:2 ${filling}`, "src/c.ts:3 three"),
    );
    expect(exact).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(detailWith(`${filling}x`)).toBe(
      joinLines(heading, OPENING_OF_LIST, "src/a.ts:1 one", `src/b.ts:2 ${filling}x`, "src/c.ts:3"),
    );
    const longest = `${filling}${xs(" three".length)}`;
    expect(detailWith(longest)).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(detailWith(`${longest}x`)).toBe(
      joinLines(heading, OPENING_OF_LIST, "src/a.ts:1 one", "src/b.ts:2", "src/c.ts:3"),
    );
  });

  it("is then the start of the ends, and only once no wrong is told any more", () => {
    const lines = ["src/a.ts:1 one", "src/b.ts:2 two"];
    const opened = [heading, OPENING_OF_LIST, "src/a.ts:1", "src/b.ts:2", "The check verify refused."];
    const end = xs(countRoomLeftBeside(...opened, ""));
    const detailWith = (printed: string) =>
      shareDetailAmongRefusingChecks(
        [checkThatPrinted("mutation", OPENING_OF_LIST, ...lines), checkThatPrinted("verify", printed)],
        [],
      );

    const exact = detailWith(end);
    expect(exact).toBe(joinLines(...opened, end));
    expect(exact).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(detailWith(`y${end}`)).toBe(joinLines(...opened, `${CUT_START}${end.slice(CUT_START.length)}`));
    expect(detailWith(end.slice(" one".length))).toBe(
      joinLines(
        heading,
        OPENING_OF_LIST,
        "src/a.ts:1 one",
        "src/b.ts:2",
        "The check verify refused.",
        end.slice(4),
      ),
    );
  });

  it("shares the room alike among the rest of the first check and the ends of the others", () => {
    const job = checkThatPrinted("mutation", `${xs(5_000)}what to do`, OPENING_OF_LIST, "src/a.ts:1 one");
    const detail = shareDetailAmongRefusingChecks(
      [job, checkThatPrinted("verify", `${"y".repeat(5_000)}1 failed`)],
      [],
    );
    const [ofFirst = "", ofVerify = ""] = detail
      .slice(joinLines(heading, OPENING_OF_LIST, "src/a.ts:1", OPENING_OF_REST_OF_FIRST, "").length)
      .split("\nThe check verify refused.\n");
    expect(ofFirst).toMatch(/^\[the start of the output is not shown\]\nx+what to do$/);
    expect(ofVerify).toMatch(/^\[the start of the output is not shown\]\ny+1 failed$/);
    expect(ofFirst).toHaveLength(ofVerify.length);
    expect(countRoomLeftBeside(detail)).toBeLessThan(2);
  });

  const placesOfLength = (chars: number) => {
    const lines: string[] = [];
    let left = chars;
    while (left > 100) {
      lines.push(`src/file-${lines.length + 10}.ts:1`.padStart(49, "p"));
      left -= 50;
    }
    return [...lines, `${"q".repeat(left - ":1".length)}:1`];
  };

  it("is then the end of the last check, which is only named, once the shares are shorter than the least useful one", () => {
    const beside = [
      heading,
      sentenceNamingOthersWithLists("mutation shard 1"),
      OPENING_OF_LIST,
      "",
      OPENING_OF_REST_OF_FIRST,
      xs(LEAST_USEFUL_SHARE_CHARS),
      "The check static refused.",
      xs(LEAST_USEFUL_SHARE_CHARS),
      "The check verify refused.",
      xs(LEAST_USEFUL_SHARE_CHARS),
      "The end.",
    ];
    const detailWith = (places: readonly string[]) =>
      shareDetailAmongRefusingChecks(
        [
          checkThatPrinted("mutation", xs(3_000), OPENING_OF_LIST, ...places),
          checkThatPrinted("mutation shard 1", OPENING_OF_LIST, ...places),
          checkThatPrinted("static", xs(3_000)),
          checkThatPrinted("verify", xs(3_000)),
        ],
        ["The end."],
      );

    const fitting = placesOfLength(countRoomLeftBeside(...beside));
    const least = detailWith(fitting);
    const cutEnd = `${CUT_START}${xs(LEAST_USEFUL_SHARE_CHARS - CUT_START.length)}`;
    expect(least).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    expect(least).toBe(
      joinLines(
        ...[
          heading,
          sentenceNamingOthersWithLists("mutation shard 1"),
          OPENING_OF_LIST,
          ...fitting,
          OPENING_OF_REST_OF_FIRST,
          cutEnd,
        ],
        ...["The check static refused.", cutEnd, "The check verify refused.", cutEnd, "The end."],
      ),
    );

    const [longer, ...others] = fitting;
    const detail = detailWith([`p${longer}`, ...others]);
    expect(detail).not.toContain("The check verify refused.");
    expect(detail).toContain(`\nThe check static refused.\n${CUT_START}x`);
    expect(detail.endsWith("x\nThese checks refused the work too: verify.\nThe end.")).toBe(true);
    for (const place of fitting) expect(detail).toContain(place);
  });

  it("is last the places, each left out whole and counted, once every other check is only named", () => {
    const opened = [heading, sentenceNamingOthersWithLists("mutation shard 1"), OPENING_OF_LIST];
    const named = "These checks refused the work too: static, verify.";
    const detailWith = (places: readonly string[]) =>
      shareDetailAmongRefusingChecks(
        [
          checkThatPrinted("mutation", xs(3_000), OPENING_OF_LIST, ...places.map((place) => `${place} one`)),
          checkThatPrinted("mutation shard 1", xs(3_000), OPENING_OF_LIST, ...places),
          checkThatPrinted("static", xs(3_000)),
          checkThatPrinted("verify", xs(3_000)),
        ],
        ["The end."],
      );

    const fitting = placesOfLength(countRoomLeftBeside(...opened, "", named, "The end."));
    const exact = detailWith(fitting);
    expect(exact).toBe(joinLines(...opened, ...fitting, named, "The end."));
    expect(exact).toHaveLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);

    const countAsLongAsThatOfAll = "100 refused lines are not told here, for want of room.";
    const places = placesOfLength(
      countRoomLeftBeside(...opened, "", countAsLongAsThatOfAll, named, "The end."),
    );
    expect(places.length).toBeGreaterThan(100);
    const tooMany = [`${xs(60)}.ts:8`, `${xs(60)}.ts:9`];
    expect(detailWith([...places, ...tooMany])).toBe(
      joinLines(
        ...[...opened, ...places, "2 refused lines are not told here, for want of room.", named, "The end."],
      ),
    );
    expect(detailWith([...places, ...tooMany.slice(1)])).toBe(
      joinLines(
        ...[...opened, ...places, "1 refused line is not told here, for want of room.", named, "The end."],
      ),
    );
    const [first, ...others] = places;
    expect(detailWith([`p${first}`, ...others, ...tooMany])).toBe(
      joinLines(
        ...[...opened, `p${first}`, ...others.slice(0, -1)],
        ...["3 refused lines are not told here, for want of room.", named, "The end."],
      ),
    );
  });

  it("is a place too when it alone is longer than the room, and the lines after it", () => {
    const longest = `${xs(MAX_REMOTE_REFUSAL_DETAIL_CHARS)}.ts:1`;
    expect(
      shareDetailAmongRefusingChecks(
        [checkThatPrinted("mutation", OPENING_OF_LIST, longest, "src/b.ts:2")],
        [],
      ),
    ).toBe(joinLines(heading, OPENING_OF_LIST, "2 refused lines are not told here, for want of room."));
  });

  it("is the heading of the first check past a thousand characters, and the names of the others past six hundred", () => {
    const job = {
      ...checkThatPrinted("mutation", OPENING_OF_LIST, "src/a.ts:1 one"),
      heading: "h".repeat(1_001),
    };
    const shards = Array.from({ length: 60 }, (_, index) =>
      checkThatPrinted(`mutation shard ${index + 10}`, xs(3_000), OPENING_OF_LIST, "src/a.ts:1 one"),
    );
    const verify = checkThatPrinted("verify", xs(6_000));
    const [first, names, ...rest] = shareDetailAmongRefusingChecks([job, ...shards, verify], []).split("\n");
    expect(first).toBe(`${"h".repeat(994)} [cut]`);
    expect(names).toHaveLength(600);
    expect(
      names?.startsWith(sentenceNamingOthersWithLists("mutation shard 10, mutation shard 11").slice(0, -1)),
    ).toBe(true);
    expect(names?.endsWith(" [cut]")).toBe(true);
    expect(rest.slice(0, 3)).toEqual([OPENING_OF_LIST, "src/a.ts:1", "The check verify refused."]);
  });

  it("names no check twice when the ends of all of them are left out", () => {
    const places = placesOfLength(MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    const checks = [
      checkThatPrinted("audit", xs(3_000)),
      checkThatPrinted("mutation", xs(3_000), OPENING_OF_LIST, ...places),
      checkThatPrinted("mutation shard 1", OPENING_OF_LIST, ...places),
      checkThatPrinted("verify", xs(3_000)),
    ];
    const lines = shareDetailAmongRefusingChecks(checks, []).split("\n");
    expect(lines.slice(0, 3)).toEqual([
      "The check audit refused.",
      sentenceNamingOthersWithLists("mutation, mutation shard 1"),
      OPENING_OF_LIST,
    ]);
    expect(lines.at(-1)).toBe("These checks refused the work too: verify.");
  });
});
