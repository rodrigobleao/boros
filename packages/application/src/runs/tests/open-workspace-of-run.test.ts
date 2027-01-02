import { CommitIdSchema, type Continuation, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { startReadyStreams } from "../../service/run.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyOf, plan, stream, twoSteps } from "../../testing/requests.ts";
import { stored } from "../../testing/stored.ts";
import { openWorkspaceOfRun } from "../open-workspace-of-run.ts";

const KILLED = { ending: { kind: "signal", signal: "SIGKILL" } } as const;
const THREE_LOSSES = [KILLED, KILLED, KILLED];
const COMMIT_OF_STEP = CommitIdSchema.parse("a".repeat(40));
const sealed = (step: number) => ({ type: "StepSealed", step, commit: COMMIT_OF_STEP });
const replanned = { type: "StreamReplanned", step: 0, steps: twoSteps, assumptions: [], usage: NO_USAGE };

type RunOfTest = {
  readonly losses?: readonly (typeof KILLED)[];
  readonly continues?: Partial<Continuation> | undefined;
  readonly log?: readonly unknown[];
  readonly step?: number;
};

async function openFor({ losses = THREE_LOSSES, continues, log = [], step = 0 }: RunOfTest) {
  const app = testApplication({});
  await plan(app, stream, twoSteps);
  await startReadyStreams(app);
  const [pending] = await app.store.transaction((tx) => tx.pendingEffects());
  if (pending?.effect.kind !== "ExecuteRun") throw new Error("No run was asked for.");
  await app.world.prepare(TEST_PROJECT, stream);
  app.world.opened.length = 0;
  app.world.streamHead = async () => COMMIT_OF_STEP;
  const { afterLosses } = await openWorkspaceOfRun(
    app,
    {
      project: TEST_PROJECT,
      pending,
      effect: {
        ...pending.effect,
        step,
        continues: continues && { interrupted: false, ...continues },
      },
      history: [
        ...(await historyOf(app, stream)),
        ...log.map((body, index) => stored(stream, 100 + index, 1, body)),
      ],
      needsCurrentTrunk: false,
      lostStarts: losses,
    },
    false,
  );
  return { orders: app.world.opened, afterLosses };
}

const startsCleanFrom = (startedFrom: string) => ({ kind: "starts_clean", startedFrom });

describe("the folder of a run of a step", () => {
  it("is kept for a run that goes on from one that was neither refused, cut short nor cleared", async () => {
    expect(await openFor({ losses: [], continues: {} })).toEqual({
      orders: ["reopen stream-1"],
      afterLosses: undefined,
    });
  });

  it("is replanted after three losses of a run that answers a clash, whatever its branch holds", async () => {
    expect(await openFor({ continues: { feedback: { kind: "conflict" } } })).toEqual({
      orders: ["reopen stream-1", "replant stream-1"],
      afterLosses: startsCleanFrom("work_put_on_trunk"),
    });
  });

  it.each([
    { holds: "nothing of a step that none was sealed of", log: [], step: 0, from: "none_of_the_step" },
    { holds: "the work of a step that was sealed", log: [sealed(0)], step: 0, from: "committed_work" },
    { holds: "only the step before", log: [sealed(0)], step: 1, from: "none_of_the_step" },
    {
      holds: "another step since the plan changed",
      log: [sealed(0), replanned],
      step: 0,
      from: "none_of_the_step",
    },
  ])("is prepared after three losses, and holds $holds", async ({ log, step, from }) => {
    for (const continues of [undefined, { interrupted: true }])
      expect(await openFor({ log, step, continues })).toEqual({
        orders: ["reopen stream-1", "prepare stream-1"],
        afterLosses: startsCleanFrom(from),
      });
  });
});
