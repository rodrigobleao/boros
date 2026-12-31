import { describe, expect, it } from "vitest";
import { listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const commit = "3".repeat(40);
const line = (path: string, number: number) => ({ path, line: number, wrong: "`<=` for `<`" });

describe("the lines of the history for the mend of a refusal", () => {
  it("say the commit and the places of a short mend that was opened, which way a mend went, and that the round put off is next", () => {
    const history = listed([
      { type: "ShortMendOpened", commit, lines: [line("src/a.ts", 3)] },
      { type: "ShortMendOpened", commit, lines: [line("src/a.ts", 3), line("src/\nb.ts", 14)] },
      { type: "MendWent", way: { kind: "short" } },
      { type: "MendWent", way: { kind: "whole", why: { kind: "too_many_lines", count: 9, limit: 5 } } },
      { type: "OwedRoundAwaited" },
      { type: "MendWent", way: { kind: "whole", why: { kind: "round_owed" } } },
    ]);
    expect(historyLines(history)).toEqual([
      "2023-11-14T22:14:20.000Z  short mend opened at 3333333333, 1 line: src/a.ts:3",
      "2023-11-14T22:15:20.000Z  short mend opened at 3333333333, 2 lines: src/a.ts:3, src/ b.ts:14",
      "2023-11-14T22:16:20.000Z  mend went the short way",
      "2023-11-14T22:17:20.000Z  mend went the whole way: no test noticed a wrong change at 9 lines, and the policy allows 5",
      "2023-11-14T22:18:20.000Z  the checks at the remote that a short mend put off are next",
      "2023-11-14T22:19:20.000Z  mend went the whole way: it was refused in the round that an earlier short mend left owed",
    ]);
  });
});
