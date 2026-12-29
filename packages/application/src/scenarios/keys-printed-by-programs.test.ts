import {
  type GateOutcome,
  MAX_GATE_DETAIL_CHARS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_SUMMARY_CHARS,
  PolicySchema,
} from "@boros/kernel";
import { expect, it } from "vitest";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { FakeChecks } from "../testing/checks.ts";
import {
  FakeWorld,
  NO_REPLAN_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "../testing/fakes.ts";
import {
  describePlacesWithoutKeys,
  holdsPartOfPrintedKey,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
} from "../testing/printed-keys.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { checksWithTrunkAnswers, type TrunkAnswer } from "../testing/trunk-answers.ts";

const BELIEVED_AT_ONCE = PolicySchema.parse({ ...NO_REPLAN_POLICY, effectTries: { firstPauseSeconds: 0 } });

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const checkedAtRemote = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote,
  checks: { repository: "acme/shop" },
});
const checkedAtEachStep = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote,
  checks: { repository: "acme/shop", everyStep: true },
});
const withSetup = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  setup: [{ name: "install", command: ["install-the-packages"] }],
});

async function workInWorld(world: FakeWorld, project: ProjectConfig = TEST_PROJECT, checks?: FakeChecks) {
  const app: TestApplication = testApplication({
    world,
    project,
    policy: BELIEVED_AT_ONCE,
    ...(checks === undefined ? {} : { checks }),
  });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return app;
}

async function workWithGate(kind: "failed" | "could_not_run", detail: string) {
  const world = new FakeWorld();
  world.onGates = () => ({ kind, gate: "tests", detail, indexInRound: 0 });
  return historyOf(await workInWorld(world), stream);
}

async function workWithCheck(kind: "failed" | "could_not_run", detail: string) {
  const checks = new FakeChecks();
  const outcome: GateOutcome = { kind, gate: "verify", detail };
  checks.onChecks = () => outcome;
  return historyOf(await workInWorld(new FakeWorld(), checkedAtEachStep, checks), stream);
}

async function workWithTrunk(answer: TrunkAnswer) {
  const world = new FakeWorld();
  return historyOf(
    await workInWorld(world, checkedAtRemote, checksWithTrunkAnswers(world, [answer])),
    stream,
  );
}

async function workWithSetup(kind: "failed" | "could_not_run", detail: string) {
  const world = new FakeWorld();
  world.onGates = ({ ref }) =>
    ref.id.endsWith("-setup") ? { kind, gate: "install", detail, indexInRound: 0 } : { kind: "passed" };
  return workInWorld(world, withSetup);
}

describePlacesWithoutKeys("what a program printed", [
  {
    place: "a gate that is asked again",
    recordedIn: "GatesAskedAgain",
    maxChars: MAX_GATE_DETAIL_CHARS,
    record: (words) => workWithGate("failed", words),
  },
  {
    place: "a gate that refused",
    recordedIn: "GatesFailed",
    maxChars: MAX_GATE_DETAIL_CHARS,
    record: (words) => workWithGate("failed", words),
  },
  {
    place: "a gate that could not run",
    recordedIn: "GatesCouldNotRun",
    maxChars: MAX_GATE_DETAIL_CHARS,
    record: (words) => workWithGate("could_not_run", words),
  },
  {
    place: "a check at the remote that refused",
    recordedIn: "GatesFailed",
    maxChars: MAX_REMOTE_REFUSAL_DETAIL_CHARS,
    record: (words) => workWithCheck("failed", words),
  },
  {
    place: "a check at the remote that could not run",
    recordedIn: "GatesCouldNotRun",
    maxChars: MAX_GATE_DETAIL_CHARS,
    record: (words) => workWithCheck("could_not_run", words),
  },
  {
    place: "a check of the trunk that is asked again",
    recordedIn: "TrunkAskedAgain",
    maxChars: MAX_REMOTE_REFUSAL_DETAIL_CHARS,
    record: (detail) => workWithTrunk({ kind: "failed", gate: "verify", detail }),
  },
  {
    place: "a check of the trunk that refused",
    recordedIn: "TrunkFailed",
    maxChars: MAX_REMOTE_REFUSAL_DETAIL_CHARS,
    record: (detail) => workWithTrunk({ kind: "failed", gate: "verify", detail }),
  },
  {
    place: "a trunk that could not be read",
    recordedIn: "TrunkUnread",
    maxChars: MAX_SUMMARY_CHARS,
    record: (words) => workWithTrunk(new Error(words)),
  },
  {
    place: "a setup that could not run",
    recordedIn: "SetupCouldNotRun",
    maxChars: MAX_GATE_DETAIL_CHARS,
    record: async (words) => historyOf(await workWithSetup("could_not_run", words), stream),
  },
  {
    place: "a setup that ended with an exit code",
    recordedIn: "SetupCouldNotRun",
    maxChars: MAX_GATE_DETAIL_CHARS,
    record: async (words) => historyOf(await workWithSetup("failed", words), stream),
  },
  {
    place: "a call that failed each time",
    recordedIn: "StreamParked",
    maxChars: MAX_SUMMARY_CHARS,
    record: async (words) => {
      const world = new FakeWorld();
      world.onIntegrate = () => {
        throw new Error(words);
      };
      return historyOf(await workInWorld(world), stream);
    },
  },
]);

it("says which setup did not pass when the first line that it printed holds a key", async () => {
  const [, ...linesFromKeyOn] = TEXT_WITH_KEY.split("\n");
  const [, ...linesFromMarkOn] = TEXT_WITH_MARK.split("\n");
  const app = await workWithSetup("failed", linesFromKeyOn.join("\n"));
  const detail = `The setup command install could not run: ${linesFromMarkOn.join("\n")}`;
  expect(await statusOf(app, stream)).toMatchObject({ status: "parked", detail });
  expect(holdsPartOfPrintedKey(JSON.stringify(await historyOf(app, stream)))).toBe(false);
});
