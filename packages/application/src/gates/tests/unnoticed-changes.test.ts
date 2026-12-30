import type { UnnoticedChanges } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MARK_OF_PRINTED_KEY, PRINTED_KEY } from "../../testing/printed-keys.ts";
import { partListsFromRest } from "../refused-line-lists.ts";
import { type RefusalByChecks, tellUnnoticedChanges } from "../unnoticed-changes.ts";

const OPENING = "The mutation gate refused these lines of the change:";
const CHECKS = { wrongChanges: { name: "mutation", command: ["make-them-again"], timeoutMs: 60_000 } };
const UNREADABLE: UnnoticedChanges = { kind: "unreadable" };

const printing = (name: string, ...lines: readonly string[]) => ({
  name,
  printedLists: lines.join("\n"),
});

const toldOf = (...refusing: RefusalByChecks["refusing"]) =>
  tellUnnoticedChanges(CHECKS, { refusing, didEveryOtherCheckPass: true }).unnoticedChanges;

const toldOfList = (...listed: readonly string[]) => toldOf(printing("mutation", OPENING, ...listed));

const numbered = (count: number, wrong = " `a();` left out") =>
  Array.from({ length: count }, (_, index) => `src/a.ts:${index + 1}${wrong}`);

describe("the unnoticed wrong changes of a refusal", () => {
  it("are one entry for each line, with each wrong change that the lists tell there once", () => {
    const shard = printing("mutation shard 1", OPENING, "src/a.ts:1 one", "src/b.ts:20 two; three");
    const other = printing("mutation (2)", OPENING, "src/a.ts:1 one, in code that nothing runs");
    const job = printing("mutation", OPENING, "src/b.ts:20 two; three", "", OPENING, "src/a.ts:1 one");
    expect(toldOf(shard, other, job)).toStrictEqual({
      kind: "lines",
      lines: [
        { path: "src/a.ts", line: 1, wrong: "one; one, in code that nothing runs" },
        { path: "src/b.ts", line: 20, wrong: "two; three" },
      ],
    });
  });

  it("are told by the check that a long name names as boros cuts it", () => {
    const long = `mutation ${"x".repeat(80)}`;
    const wrongChanges = { ...CHECKS.wrongChanges, name: `${long.slice(0, 54)} [cut]` };
    const refusal = { refusing: [printing(long, OPENING, "src/a.ts:1 one")], didEveryOtherCheckPass: true };
    expect(tellUnnoticedChanges({ wrongChanges }, refusal).unnoticedChanges?.kind).toBe("lines");
  });

  it("are told line by line up to twenty, and by their number from there on, whatever is said of each", () => {
    expect(toldOfList(...numbered(20))).toMatchObject({ kind: "lines", lines: { length: 20 } });
    expect(toldOfList(...numbered(21))).toStrictEqual({ kind: "too_many_lines", count: 21 });
    expect(toldOfList(...numbered(21, ""))).toStrictEqual({ kind: "too_many_lines", count: 21 });
  });

  it("are not told when no project names the check, or when it is not among those that refused", () => {
    const refusing = [printing("mutation", OPENING, "src/a.ts:1 one")];
    for (const checks of [undefined, {}])
      expect(tellUnnoticedChanges(checks, { refusing, didEveryOtherCheckPass: true })).toStrictEqual({});
    const others = [printing("mutations", OPENING, "src/a.ts:1 one")];
    for (const didEveryOtherCheckPass of [true, false])
      expect(tellUnnoticedChanges(CHECKS, { refusing: others, didEveryOtherCheckPass })).toStrictEqual({});
  });

  it("are not looked for when another check refused, or did not pass", () => {
    const own = printing("mutation", OPENING, "src/a.ts:1 one");
    expect(toldOf(printing("verify", "3 tests failed"), own)).toStrictEqual({ kind: "not_alone" });
    const beside = { refusing: [own], didEveryOtherCheckPass: false };
    expect(tellUnnoticedChanges(CHECKS, beside)).toStrictEqual({ unnoticedChanges: { kind: "not_alone" } });
  });
});

describe("the lines of a refusal", () => {
  const LEFT_OUT =
    "left out of the list below for want of room: the list further up in the output has all of them.";

  it.each([
    ["one line was left out", ["1 refused line is"]],
    ["several lines were left out", ["7 refused lines are"]],
  ])("cannot be read when the output says that %s", (_what, [said]) => {
    const printed = [`${said} ${LEFT_OUT}`, OPENING, "src/a.ts:1 one"];
    expect(toldOf(printing("mutation", ...printed))).toStrictEqual(UNREADABLE);
  });

  it("are read when only a wrong change holds the words for lines that were left out", () => {
    const held = `src/a.ts:1 \`say("${LEFT_OUT}")\` left out`;
    expect(toldOf(printing("mutation", held, "", OPENING, held))).toMatchObject({ kind: "lines" });
  });

  it("cannot be read when one of several checks left no list", () => {
    const shard = printing("mutation shard 1", OPENING, "src/a.ts:1 one");
    expect(toldOf(shard, printing("mutation", "It ended."))).toStrictEqual(UNREADABLE);
  });

  it("cannot be read when a list tells one without what is wrong, also when another list says something of it", () => {
    expect(toldOfList("src/a.ts:1 one", "src/b.ts:2")).toStrictEqual(UNREADABLE);
    const shards = [printing("mutation shard 1", OPENING, "src/a.ts:1 one")];
    expect(toldOf(...shards, printing("mutation shard 2", OPENING, "src/a.ts:1"))).toStrictEqual(UNREADABLE);
  });

  it.each([
    "says that no test can see it go wrong, and names no kind of line: it is quiet",
    "is one of too many lines that say no test can see them go wrong: quiet: it is",
  ])("cannot be read when one excuses itself wrongly, alone or after a wrong change: %s", (excuse) => {
    expect(toldOfList("src/a.ts:1 one", `src/b.ts:2 ${excuse}`)).toStrictEqual(UNREADABLE);
    expect(toldOfList(`src/b.ts:2 two; ${excuse}`)).toStrictEqual(UNREADABLE);
  });

  it("cannot be read when the list breaks off at a line that held a key, which is told nowhere", () => {
    const listed = ["src/a.ts:1 one", `src/b.ts:2 \`sign("${PRINTED_KEY}")\` left out`, "src/c.ts:3 three"];
    expect(toldOfList(...listed)).toStrictEqual(UNREADABLE);
    expect(toldOfList("src/a.ts:1 one", MARK_OF_PRINTED_KEY)).toStrictEqual(UNREADABLE);
  });

  it("are read when a key was printed outside the list", () => {
    const printed = [`signed in with ${PRINTED_KEY}`, OPENING, "src/a.ts:1 one", "", `again ${PRINTED_KEY}`];
    expect(partListsFromRest(printed.join("\n")).isListBrokenByKey).toBe(false);
    expect(toldOf(printing("mutation", ...printed))).toStrictEqual({
      kind: "lines",
      lines: [{ path: "src/a.ts", line: 1, wrong: "one" }],
    });
  });

  it("cannot be read when the log does not hold a line as it was told", () => {
    expect(toldOfList(`src/a.ts:1 ${"w".repeat(2_000)}`)).toMatchObject({ kind: "lines" });
    expect(toldOfList(`src/a.ts:1 ${"w".repeat(2_001)}`)).toStrictEqual(UNREADABLE);
    expect(toldOfList(`${"p".repeat(400)}:1 one`)).toMatchObject({ kind: "lines" });
    expect(toldOfList(`${"p".repeat(401)}:1 one`)).toStrictEqual(UNREADABLE);
  });
});
