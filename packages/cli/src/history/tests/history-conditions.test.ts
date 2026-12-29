import { describe, expect, it } from "vitest";
import { COMMIT, listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

describe("the conditions that a stream ran under, as its events hold them", () => {
  const BASE = "89abcdef0123456789abcdef0123456789abcdef";
  const ran = { step: 0, attempt: 1, usage: USAGE };
  const postponed = { ...ran, runtime: "claude", until: 1_700_003_600_000, why: "no quota" };
  const gates = ["types", "tests"];
  const answered = { ...USAGE, model: "claude-opus-5-6" };
  const passed = { type: "GatesPassed", purpose: "step" };

  it.each([
    [
      { type: "RunSucceeded", ...ran, summary: "done", base: BASE },
      "run succeeded, step 1, attempt 1, base 89abcdef01: done  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RunSucceeded", ...ran, summary: "done" },
      "run succeeded, step 1, attempt 1: done  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RunFailed", ...ran, why: "gave up", base: BASE },
      "run failed, step 1, attempt 1, base 89abcdef01: gave up  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RunFailed", ...ran, why: "gave up" },
      "run failed, step 1, attempt 1: gave up  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RunWithoutTurn", ...ran, why: "no session", base: BASE },
      "run had no turn, step 1, attempt 1, base 89abcdef01: no session  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RunOutOfReach", ...ran, why: "only the\nmerge is left", base: BASE },
      "run had only work left out of its reach, step 1, attempt 1, base 89abcdef01: only the merge is left  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RunBlockedOutside", ...ran, why: "node\naborts", base: BASE },
      "run stopped by something outside its folder, step 1, attempt 1, base 89abcdef01: node aborts  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RunPostponed", ...postponed, base: BASE },
      "run postponed, step 1, attempt 1, base 89abcdef01, claude until 2023-11-14T23:13:20.000Z: no quota  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    ...[
      ["run", "a run"],
      ["diagnosis", "a diagnosis"],
      ["replanning", "a new plan"],
      ["analysis", "an analyst"],
      ["review", "a review"],
    ].map(([work, session]): [object, string] => [
      { type: "RequestCalledInvalid", work, ...ran, why: "a message\nhas no text" },
      `request of ${session} called invalid by the vendor, step 1, attempt 1: a message has no text  (consumed 2.0k tokens, $0.12, 1m 5s)`,
    ]),
    [
      { type: "RequestCalledInvalid", work: "run", ...ran, why: "no text", base: BASE },
      "request of a run called invalid by the vendor, step 1, attempt 1, base 89abcdef01: no text  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    [
      { type: "RequestCalledInvalid", work: "planning", usage: USAGE, why: "no text" },
      "request of a planning called invalid by the vendor: no text  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ],
    ...[{ step: 0 }, { attempt: 1 }].map((halfOfPlace): [object, string] => [
      { type: "RequestCalledInvalid", work: "run", ...halfOfPlace, usage: USAGE, why: "no text" },
      "request of a run called invalid by the vendor: no text  (consumed 2.0k tokens, $0.12, 1m 5s)",
    ]),
    [passed, "gates passed (step)"],
    [{ ...passed, commit: COMMIT }, "gates passed (step) at 0123456789"],
    [{ ...passed, gates }, "gates passed (step): types, tests"],
    [{ ...passed, gates: [] }, "gates passed (step): no gate"],
    [{ ...passed, remote: true }, "gates passed (step): the checks at the remote"],
    [
      { ...passed, commit: COMMIT, gates, remote: true },
      "gates passed (step) at 0123456789: types, tests, the checks at the remote",
    ],
    [
      { type: "RunSucceeded", ...ran, summary: "done", usage: answered },
      "run succeeded, step 1, attempt 1: done  (consumed 2.0k tokens, $0.12, 1m 5s, answered by claude-opus-5-6)",
    ],
    [
      { type: "ReviewPassed", round: 1, usage: answered },
      "review passed, round 1  (consumed 2.0k tokens, $0.12, 1m 5s, answered by claude-opus-5-6)",
    ],
    [
      { type: "WorkStopped", usage: { ...USAGE, model: "opus\u001b[31m\nnew" } },
      "work stopped  (consumed 2.0k tokens, $0.12, 1m 5s, answered by opus new)",
    ],
  ])("reads %j as one whole line", (body, line) => {
    expect(historyLines(listed([body]))).toEqual([`2023-11-14T22:14:20.000Z  ${line}`]);
  });
});
