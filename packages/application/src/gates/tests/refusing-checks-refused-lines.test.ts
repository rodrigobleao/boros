import { describe, expect, it } from "vitest";
import {
  checkThatPrinted,
  joinLines,
  OPENING_OF_LIST,
  OPENING_OF_REST_OF_FIRST,
  sentenceNamingOthersWithLists,
} from "../../testing/refusals-with-lists.ts";
import { shareDetailAmongRefusingChecks } from "../refusing-checks.ts";

describe("the detail of a refusal by checks that list refused lines", () => {
  it("tells the lines after the first heading and the names of the others, then the rest of the first and the other checks", () => {
    const job = checkThatPrinted(
      "mutation",
      "Shard 1 of 16:",
      OPENING_OF_LIST,
      "src/a.ts:1 one",
      "src/b.ts:2",
      "Failed.",
    );
    const shard = checkThatPrinted(
      "mutation shard 1",
      "tried",
      OPENING_OF_LIST,
      "src/a.ts:1 one",
      "src/b.ts:2 two",
    );
    const another = checkThatPrinted(
      "mutation shard 2",
      "tried",
      OPENING_OF_LIST,
      "src/c.ts:3 three",
      "src/c.ts:3 four",
    );
    const verify = checkThatPrinted("verify", "src/a.ts:1 failed", "1 failed\n");
    expect(shareDetailAmongRefusingChecks([job, shard, another, verify], ["The end."])).toBe(
      joinLines(
        "The check mutation refused.",
        sentenceNamingOthersWithLists("mutation shard 1, mutation shard 2"),
        OPENING_OF_LIST,
        "src/a.ts:1 one",
        "src/b.ts:2 two",
        "src/c.ts:3 three; four",
        OPENING_OF_REST_OF_FIRST,
        "Shard 1 of 16:\nFailed.",
        "The check verify refused.",
        "src/a.ts:1 failed\n1 failed\n",
        "The end.",
      ),
    );
  });

  it("opens with the heading of the first check also when that one listed none, and tells the rest of the first that did under its own heading", () => {
    const audit = checkThatPrinted("audit", "a key was found");
    const job = checkThatPrinted("mutation", "What to do.", OPENING_OF_LIST, "src/a.ts:1 one");
    const shard = checkThatPrinted("mutation shard 1", "What to do.", OPENING_OF_LIST, "src/a.ts:1 one");
    expect(shareDetailAmongRefusingChecks([audit, job, shard, checkThatPrinted("verify")], [])).toBe(
      joinLines(
        "The check audit refused.",
        sentenceNamingOthersWithLists("mutation, mutation shard 1"),
        OPENING_OF_LIST,
        "src/a.ts:1 one",
        OPENING_OF_REST_OF_FIRST,
        "a key was found",
        "The check mutation refused.",
        "What to do.",
        "The check verify refused.",
      ),
    );
  });

  it("tells each line once when one check alone refused, though it printed them twice", () => {
    const said = ["src/a.ts:1 one", "src/b.ts:2 two"];
    const only = checkThatPrinted(
      "build",
      "Unnoticed:",
      ...said,
      "",
      "What to do.",
      OPENING_OF_LIST,
      ...said,
      "Failed.\n",
    );
    expect(shareDetailAmongRefusingChecks([only], ["The end."])).toBe(
      joinLines(
        "The check build refused.",
        OPENING_OF_LIST,
        ...said,
        OPENING_OF_REST_OF_FIRST,
        "Unnoticed:\n\nWhat to do.\nFailed.",
        "The end.",
      ),
    );
  });

  it("says nothing of the rest of the first check when it printed nothing else", () => {
    expect(
      shareDetailAmongRefusingChecks(
        [checkThatPrinted("mutation", "", OPENING_OF_LIST, "src/a.ts:1", "")],
        [],
      ),
    ).toBe(joinLines("The check mutation refused.", OPENING_OF_LIST, "src/a.ts:1"));
    const silent = checkThatPrinted("audit");
    expect(
      shareDetailAmongRefusingChecks(
        [silent, checkThatPrinted("mutation", OPENING_OF_LIST, "src/a.ts:1")],
        [],
      ),
    ).toBe(
      joinLines(
        "The check audit refused.",
        sentenceNamingOthersWithLists("mutation"),
        OPENING_OF_LIST,
        "src/a.ts:1",
        "The check mutation refused.",
      ),
    );
  });
});
