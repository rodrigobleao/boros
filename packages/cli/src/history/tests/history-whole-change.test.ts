import { expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

it("tells in the history that the checks of a whole change are next, that one refused it and what came of it", () => {
  const refused = { gate: "tests", detail: "FAIL a.test.ts" };
  const lines = historyLines(
    listed([
      { type: "ChecksAwaited", purpose: "change" },
      { type: "GatesFailed", purpose: "change", ...refused },
      { type: "StepRetryGranted", step: 1, attempt: 2, feedback: { kind: "change_refused", ...refused } },
      {
        type: "GatesPassed",
        purpose: "change",
        commit: COMMIT,
        gates: ["types", "tests"],
        remote: true,
      },
    ]),
  );
  expect(lines).toEqual([
    expect.stringMatching(
      /Z {2}every step is sealed, the checks at the remote of the whole change are next$/,
    ),
    expect.stringMatching(/Z {2}gates failed \(change\), gate tests$/),
    expect.stringMatching(/FAIL a\.test\.ts$/),
    expect.stringMatching(
      /Z {2}retry granted, step 2, attempt 2, after a whole change that its checks refused$/,
    ),
    expect.stringMatching(
      /Z {2}gates passed \(change\) at 0123456789: types, tests, the checks at the remote$/,
    ),
  ]);
});

it.each([
  [[0], "lines of step 1"],
  [[0, 2, 4], "lines of steps 1, 3, 5"],
])("tells beside a refusal which steps wrote the refused lines: %j", (writtenBySteps, shown) => {
  const refused = { purpose: "change", gate: "mutation", detail: "src/model.ts:12 survived" } as const;
  const lines = historyLines(listed([{ type: "GatesFailed", ...refused, writtenBySteps }]));
  expect(lines).toEqual([
    expect.stringMatching(new RegExp(`Z {2}gates failed \\(change\\), gate mutation, ${shown}$`)),
    expect.stringMatching(/src\/model\.ts:12 survived$/),
  ]);
});
