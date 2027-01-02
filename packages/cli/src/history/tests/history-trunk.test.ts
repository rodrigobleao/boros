import { describe, expect, it } from "vitest";
import { listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const [FIRST, SECOND, THIRD] = ["1".repeat(40), "2".repeat(40), "3".repeat(40)];
const quiet = { commit: SECOND, title: "docs: how to start the shop", paths: [] };
const touching = { commit: THIRD, title: "feat: cents\nin prices", paths: ["src/price.ts", "src/cart.ts"] };
const compared = { type: "TrunkCompared", from: FIRST, to: THIRD };

const linesOf = (body: object) => historyLines(listed([body])).map((shown) => shown.replace(/^\S+ {2}/, ""));

describe("the lines of the history for what entered the trunk while a stream stood still", () => {
  it.each([
    [
      { ...compared, entries: [quiet] },
      "trunk compared with the work from 1111111111 to 3333333333, 1 entered, none touches the work",
    ],
    [
      { ...compared, entries: [touching, quiet] },
      "trunk compared with the work from 1111111111 to 3333333333, 2 entered, touching the work: 3333333333 feat: cents in prices (src/price.ts, src/cart.ts)",
    ],
    [
      {
        ...compared,
        entries: [
          { ...touching, pathsLeftOut: 3 },
          { ...quiet, paths: ["README.md"] },
        ],
      },
      "trunk compared with the work from 1111111111 to 3333333333, 2 entered, touching the work: 3333333333 feat: cents in prices (src/price.ts, src/cart.ts and 3 more); 2222222222 docs: how to start the shop (README.md)",
    ],
    [
      { ...compared, entries: [quiet], entriesLeftOut: 12 },
      "trunk compared with the work from 1111111111 to 3333333333, 13 entered, 12 not named in the log, none touches the work",
    ],
    [
      { type: "StepRunForTrunkGranted", step: 1, attempt: 2 },
      "run granted for what entered the trunk, step 2, attempt 2",
    ],
  ])("say which entries touch the work, and the run that is given for them: %j", (body, line) => {
    expect(linesOf(body)).toEqual([line]);
  });
});
