import { describe, expect, it } from "vitest";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../testing/checked-projects.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { runsOfSteps } from "../testing/newer-trunk.ts";
import { workOnStream } from "../testing/owed-rounds.ts";
import { historyOf, statusOf, stream } from "../testing/requests.ts";
import {
  ABOUT_MEND,
  kindsSinceMend,
  logSinceMend,
  type MendTried,
  roundsOfWrongChanges,
  shopAskedAfterEveryStep,
  shopWhereMend,
  TEST_THAT_WAS_THERE,
  waysOfMendsIn,
  wentWhole,
} from "../testing/shop-with-short-mend.ts";
import {
  isRoundOfWrongChanges,
  type LeaveFiles,
  leaveTestsAlone,
  PROJECT_WITH_SHORT_MENDS,
  TEST_OF_MEND,
} from "../testing/short-mends.ts";

const leaveCodeTouched: LeaveFiles = ({ memory }, { workspace }) =>
  memory.write(workspace.path, TEST_OF_MEND, "expects the round\n");

const leaveTestLoosened: LeaveFiles = (world, request) => {
  leaveTestsAlone(world, request);
  world.memory.write(request.workspace.path, TEST_THAT_WAS_THERE, "expects one\n");
};

const leaveOnlyWhatWasRefused: LeaveFiles = (world, request) => {
  leaveTestsAlone(world, request);
  world.memory.remove(request.workspace.path, TEST_OF_MEND);
};

const running = { name: "again", command: ["node", `./${TEST_OF_MEND}`], timeoutMs: 1_000 };
const withMore = (more: object): ProjectConfig =>
  ProjectConfigSchema.parse({ ...PROJECT_WITH_SHORT_MENDS, ...more });
const withWrongChanges = (wrongChanges: object): ProjectConfig =>
  withMore({ checks: { ...PROJECT_WITH_SHORT_MENDS.checks, wrongChanges } });

type GoesWhole = { readonly when: string; readonly why: string } & MendTried & {
    readonly project?: ProjectConfig;
  };

const NOT_TRIED: readonly GoesWhole[] = [
  { when: "it touched the code", why: "not_only_tests", leaves: leaveCodeTouched },
  { when: "it changed nothing", why: "not_only_tests", leaves: leaveOnlyWhatWasRefused },
  { when: "it loosened a test", why: "loosens_test", leaves: leaveTestLoosened },
  {
    when: "it added a file that the setup runs by name",
    why: "not_only_tests",
    project: withMore({ setup: [running] }),
  },
  {
    when: "it added a file that a gate runs by name",
    why: "not_only_tests",
    project: withMore({ gates: [...PROJECT_WITH_SHORT_MENDS.gates, running] }),
  },
  {
    when: "it added a file that the command which tries it runs by name",
    why: "not_only_tests",
    project: withWrongChanges(running),
  },
  {
    when: "the project names no such command any more",
    why: "could_not_be_tried",
    project: PROJECT_CHECKED_ONCE_WHOLE,
  },
];

const TRIED: readonly GoesWhole[] = [
  { when: "the command ended with 1", why: "still_unnoticed", ends: { kind: "refused", printed: "1 left" } },
  {
    when: "the command ended with 2",
    why: "could_not_be_tried",
    ends: { kind: "refused", printed: "A test fails.", exitCode: 2 },
  },
  {
    when: "the command went on past its limit",
    why: "could_not_be_tried",
    ends: { kind: "lasted", printed: "Mutation: 1 wrong change" },
  },
  {
    when: "the command went on past its limit and printed nothing",
    why: "could_not_be_tried",
    ends: { kind: "lasted", printed: "" },
  },
  {
    when: "a signal ended the command, whatever code it left",
    why: "could_not_be_tried",
    ends: { kind: "ended_by_signal", exitCode: 1, printed: "" },
  },
];

async function expectWholeWayAsToday(app: TestApplication, why: string): Promise<void> {
  const history = await historyOf(app, stream);
  expect(waysOfMendsIn(history)).toStrictEqual([wentWhole(why)]);
  expect((await kindsSinceMend(app)).slice(0, 5)).toEqual([
    "MendWent",
    "GatesPassed",
    "StepSealed",
    "ChecksAwaited",
    "GatesPassed",
  ]);
  expect(logSinceMend(app).filter((line) => !/^(?:gates|commit) /.test(line))).toEqual([
    "offer stream-1",
    "remote",
    "review stream-1 round 1",
    "merge stream-1",
  ]);
  expect(history.filter(({ body }) => body.type === "StepRetryGranted")).toHaveLength(1);
  expect(runsOfSteps(app)).toHaveLength(2);
  expect((await statusOf(app, stream)).status).toBe("merged");
}

describe("a mend that goes the whole way", () => {
  it.each(NOT_TRIED)(
    "is judged by the remote before its review, and the command is not run, when $when",
    async ({ why, project = PROJECT_WITH_SHORT_MENDS, ...tried }) => {
      const { app } = shopWhereMend(tried, { project });
      await workOnStream(app);
      await expectWholeWayAsToday(app, why);
      expect(roundsOfWrongChanges(app)).toEqual([]);
    },
  );

  it.each(TRIED)(
    "is judged by the remote before its review, with no attempt spent, when $when",
    async ({ why, ...tried }) => {
      const { troubles, app } = shopWhereMend(tried);
      await workOnStream(app);
      await expectWholeWayAsToday(app, why);
      expect(roundsOfWrongChanges(app)).toHaveLength(1);
      expect(troubles.lastToldOf(ABOUT_MEND)).toEqual([]);
    },
  );

  it("says so before the checks of its step are awaited, in a project that asks them after every step", async () => {
    const { checks, app } = shopAskedAfterEveryStep({ leaves: leaveCodeTouched });
    await workOnStream(app);
    expect((await kindsSinceMend(app)).slice(0, 4)).toEqual([
      "MendWent",
      "ChecksAwaited",
      "GatesPassed",
      "StepSealed",
    ]);
    expect(waysOfMendsIn(await historyOf(app, stream))).toStrictEqual([wentWhole("not_only_tests")]);
    expect(checks.judged).toHaveLength(3);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it.each([
    {
      when: "what it changed cannot be read",
      fail: ({ world }: TestApplication) => {
        world.filesChangedSince = () => Promise.reject(new Error("The disk is away."));
      },
    },
    {
      when: "the command could not be started at all",
      fail: ({ world }: TestApplication) => {
        const runRound = world.runRound.bind(world);
        world.runRound = async (request, isGivenUp) => {
          if (isRoundOfWrongChanges(request)) throw new Error("The disk is away.");
          return runRound(request, isGivenUp);
        };
      },
    },
  ])("is judged by the remote, and boros tells its owner why, when $when", async ({ fail }) => {
    const { troubles, app } = shopWhereMend();
    fail(app);
    await workOnStream(app);
    await expectWholeWayAsToday(app, "could_not_be_tried");
    expect(troubles.lastToldOf(ABOUT_MEND)).toEqual([
      `${ABOUT_MEND} could not be tried on this machine, and the checks at the remote judge it: The disk is away.`,
    ]);
    expect(troubles.kindOfEachSubject.get(ABOUT_MEND)).toBe("ended");
  });

  it("could not be tried when the sandbox runs no command at all, though this one seemed to end with 1", async () => {
    const { world, app } = shopWhereMend({ ends: { kind: "refused", printed: "" } });
    world.evidenceOfFailedGate = async () => ({
      kind: "could_not_run",
      gate: "mutation",
      firstLines: "",
      ending: { kind: "exited", exitCode: 1 },
    });
    await workOnStream(app);
    await expectWholeWayAsToday(app, "could_not_be_tried");
  });
});
