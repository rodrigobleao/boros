import { ProjectConfigSchema, type StoredEvent } from "@boros/application";
import {
  CHECKS_AWAITED_ON_TOP,
  directoryOf,
  handClock,
  logOfBodies,
  logWithBothRounds,
  PUT_ON_TOP,
  SAID_BY_CHECKS,
  SAID_BY_LAST_GATES,
  TEST_PROJECT,
  testApplication,
} from "@boros/application/testing";
import {
  ABSENT,
  CommitIdSchema,
  evolve,
  GateNameSchema,
  InstantSchema,
  type StreamState,
} from "@boros/kernel";
import { expect, it } from "vitest";
import { describeWaitForTrunk } from "../../reports/overview-red-trunk.ts";
import { overview } from "../commands.ts";

async function whereStreamIsAfter(history: readonly StoredEvent[]): Promise<string | undefined> {
  const project = ProjectConfigSchema.parse(TEST_PROJECT);
  const app = { ...testApplication({ clock: handClock() }), projects: directoryOf(project) };
  await app.store.transaction((tx) => tx.append(history));
  const [line = ""] = await overview(app);
  return line.split("  ")[1];
}

const IN_LINE = ", 1 of 1 in the line to the trunk";
const cancelled = [
  { type: "StreamParked", reason: "cancelled", detail: "Later." },
  { type: "StreamResumed" },
];

it.each([
  [
    "both sides, while neither passed",
    logWithBothRounds(),
    "waiting for the checks at the remote and for its last gates before the trunk",
  ],
  [
    "both sides, once a refusal of one is asked again",
    logWithBothRounds(SAID_BY_CHECKS.doubted),
    "waiting for the checks at the remote and for its last gates before the trunk",
  ],
  [
    "the checks alone, once the last gates passed",
    logWithBothRounds(SAID_BY_LAST_GATES.passed),
    "waiting for the checks at the remote",
  ],
  [
    "the checks alone, taken up again after the last gates passed",
    logWithBothRounds(SAID_BY_LAST_GATES.passed, ...cancelled),
    "waiting for the checks at the remote",
  ],
  [
    "the last gates alone, once the checks passed",
    logWithBothRounds(SAID_BY_CHECKS.passed),
    "waiting for its last gates before the trunk",
  ],
  [
    "what it said before, with no last gates beside",
    logOfBodies(...PUT_ON_TOP, CHECKS_AWAITED_ON_TOP),
    "reverifying",
  ],
])("boros status names, of a stream on top of the trunk, %s", async (_which, history, words) => {
  expect(await whereStreamIsAfter(history)).toBe(`${words}${IN_LINE}`);
});

it("boros status says that a stream waits for a red trunk and for its last gates, while both go on", () => {
  const stateAfter = (history: readonly StoredEvent[]) =>
    history.reduce<StreamState>((state, { body }) => evolve(state, body), ABSENT);
  const [first] = logWithBothRounds();
  if (first === undefined) throw new Error("The log is empty.");
  const { stream, project } = first.meta;
  const red = {
    project,
    commit: CommitIdSchema.parse("d".repeat(40)),
    gate: GateNameSchema.parse("static"),
    since: InstantSchema.parse(1),
    streams: [stream],
    detail: "1 failed",
  };
  const waits = "waiting for the trunk, which the check static refuses by itself";
  const told = (history: readonly StoredEvent[]) => describeWaitForTrunk(stream, stateAfter(history), [red]);
  expect(told(logWithBothRounds())).toBe(`${waits}, and for its last gates before the trunk`);
  expect(told(logWithBothRounds(SAID_BY_LAST_GATES.passed))).toBe(waits);
});
