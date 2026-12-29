import { describe, expect, it } from "vitest";
import {
  describeRedTrunkAsFirstTold,
  describeRedTrunkToOwner,
  describeWaitForRedTrunk,
  MAX_REPORT_SHOWN_CHARS,
  RedTrunkSchema,
} from "../red-trunk.ts";

const COMMIT = "a".repeat(40);

const redTrunk = (changed: object = {}) =>
  RedTrunkSchema.parse({
    project: "shop",
    commit: COMMIT,
    gate: "verify",
    since: 1_700_000_000_000,
    streams: ["books", "maps"],
    detail: "1 failed",
    ...changed,
  });

const WITHOUT_REPORT = `The trunk of the project shop is red at ${COMMIT} for the check verify, which has refused it without the change of any stream since 2023-11-14T22:13:20.000Z. Streams that wait for it: 2. They go on by themselves once it moves or the check passes there, and a request that mends it is judged as usual.`;

describe("a red trunk, in words for the owner", () => {
  it("says at which commit, for which check, since when, how many streams wait, that a mend is judged as usual, and what the check reported", () => {
    expect(describeRedTrunkToOwner(redTrunk())).toBe(`${WITHOUT_REPORT} The check reported: 1 failed`);
  });

  it("says that the check reported nothing when nothing of it can be seen", () => {
    const words = describeRedTrunkToOwner(redTrunk({ detail: "\u001b[31m\n \u200b\n" }));
    expect(words).toBe(`${WITHOUT_REPORT} The check reported nothing.`);
  });

  it("says of what was told first that it was so then, and what the check had reported by then, and where to see what is so now", () => {
    const { streams } = redTrunk({ streams: ["books"] });
    const now = redTrunk({ streams: ["books", "maps", "prices"], detail: "2 failed" });
    const opening = WITHOUT_REPORT.replace(
      "Streams that wait for it: 2.",
      "Streams that waited for it when this was first told: 1, and `boros status` says how many wait now.",
    );
    expect(describeRedTrunkAsFirstTold(now, { streams, detail: "1 failed" })).toBe(
      `${opening} By then the check had reported: 1 failed`,
    );
    expect(describeRedTrunkAsFirstTold(now, { streams, detail: "" })).toBe(
      `${opening} By then the check had reported nothing.`,
    );
  });

  it("keeps the end of a report that is too long, with a mark where it was cut, and all of one that just fits", () => {
    const reportOf = (chars: number) => {
      const detail = `${"x".repeat(chars - "the end".length)}the end`;
      return describeRedTrunkToOwner(redTrunk({ detail })).split("The check reported: ")[1];
    };
    const whole = `${"x".repeat(MAX_REPORT_SHOWN_CHARS - 7)}the end`;
    expect(reportOf(MAX_REPORT_SHOWN_CHARS - 1)).toBe(whole.slice(1));
    expect(reportOf(MAX_REPORT_SHOWN_CHARS)).toBe(whole);
    expect(reportOf(MAX_REPORT_SHOWN_CHARS + 1)).toBe(`[cut] ${whole.slice("[cut] ".length)}`);
  });

  it("stays on one line and commands no terminal, in the name of the check and in what it reported", () => {
    const sent = redTrunk({
      gate: "ver\u001b[2Jify\nall",
      detail: "\u001b[31mFAIL\u001b[0m a\n\tb\u202e\u0007",
    });
    expect(describeRedTrunkToOwner(sent)).toBe(
      `${WITHOUT_REPORT.replace("check verify", "check verify all")} The check reported: FAIL a b`,
    );
    expect(describeWaitForRedTrunk(sent)).toBe(
      "waiting for the trunk, which the check verify all refuses by itself",
    );
  });
});
