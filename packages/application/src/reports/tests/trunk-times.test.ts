import { describe, expect, it } from "vitest";
import { handleCommand, systemCommandMeta } from "../../log/handle-command.ts";
import type { StoredEvent } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeWorld, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { reportOf } from "../report.ts";

const remote = { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] };
const checked = ProjectConfigSchema.parse({ ...TEST_PROJECT, remote, checks: { repository: "acme/shop" } });

const DURATION_OF_TRUNK_CHECKS_MS = 600_000;
const DURATION_OF_THE_RUN_MS = 120_000;

const instantOf = (history: readonly StoredEvent[], type: string) =>
  history.find(({ body }) => body.type === type)?.meta.occurredAt;

function applicationWithSlowTrunkChecks() {
  const clock = handClock();
  const world = new FakeWorld();
  const checks = new FakeChecks();
  checks.onChecks = (commit) => {
    if (commit === world.trunk) clock.advance(DURATION_OF_TRUNK_CHECKS_MS);
    return { kind: "passed" };
  };
  world.onRun = () => {
    clock.advance(DURATION_OF_THE_RUN_MS);
    return { kind: "succeeded", summary: "done" };
  };
  return { clock, world, app: testApplication({ world, checks, project: checked, clock }) };
}

describe("the time of a stream that entered the trunk", () => {
  it("ends at its entry for the report, whenever the trunk was read after it", async () => {
    const { app } = applicationWithSlowTrunkChecks();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    const entered = instantOf(history, "StreamMerged") ?? 0;
    expect(instantOf(history, "TrunkPassed")).toBeGreaterThanOrEqual(entered + DURATION_OF_TRUNK_CHECKS_MS);
    expect(entered - (history[0]?.meta.occurredAt ?? 0)).toBe(DURATION_OF_THE_RUN_MS);
    expect(reportOf([history]).msToMerge).toBe(DURATION_OF_THE_RUN_MS);
  });

  it("is the instant of the entry in a notice that is told after the trunk was read", async () => {
    const { app, clock, world } = applicationWithSlowTrunkChecks();
    let refusals = 1;
    world.onNotice = () => {
      if (refusals-- > 0) throw new Error("The address of the notices is away.");
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const [first] = await historyOf(app, stream);
    if (!first) throw new Error("The stream has no event.");
    const meta = systemCommandMeta(app, {
      organization: first.meta.organization,
      project: first.meta.project,
    });
    clock.advance(DURATION_OF_TRUNK_CHECKS_MS);
    const report = {
      type: "ReportTrunk",
      commit: world.trunk,
      reading: 1,
      outcome: { kind: "passed" },
    } as const;
    await app.store.transaction((tx) => handleCommand(app, tx, meta, stream, report));
    await runPastPauses(app, clock);

    const entered = instantOf(await historyOf(app, stream), "StreamMerged");
    expect(world.notices).toMatchObject([{ ending: "merged", at: entered }]);
  });
});
