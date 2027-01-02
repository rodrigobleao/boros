import type { GateOutcome } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../project/project.ts";
import { FakeChecks } from "../testing/checks.ts";
import { entriesInOrder } from "../testing/entry-line.ts";
import { TEST_PROJECT } from "../testing/fakes.ts";
import { letWorkSettle, oneStep, plan, until } from "../testing/requests.ts";
import { typesOf } from "../testing/sessions-at-work.ts";
import {
  appWithPlaces,
  askUrgent,
  first,
  holdFirstSessionsOf,
  listSessions,
  second,
  startWork,
  statusesOf,
  streamsStopped,
  untilMerged,
  urgent,
} from "../testing/urgent-places.ts";

const project = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop" },
});
const REFUSED: GateOutcome = { kind: "failed", gate: "build", detail: "src/books.ts does not build" };

const STAGES = [
  { stage: "a mend", policy: {}, answers: [REFUSED], does: "urgent implement 2 goes on", trunkMoves: false },
  {
    stage: "a review",
    policy: { review: { fromTier: "T0" } },
    answers: [],
    does: "urgent review 1",
    trunkMoves: false,
  },
  { stage: "its gates on a trunk that moved", policy: {}, answers: [], does: undefined, trunkMoves: true },
];

describe("an urgent stream that gave its place up to wait for the remote, and needs one again", () => {
  it.each(STAGES)("takes one at once for $stage", async ({ policy, answers, does, trunkMoves }) => {
    const checks = new FakeChecks();
    const bench = appWithPlaces(1, { project, checks }, { gates: { rerunsOnFailure: 0 }, ...policy });
    const { app, mostAtOnce } = bench;
    const left = [...answers];
    holdFirstSessionsOf(app.world, second);
    checks.holdNext(1);
    await askUrgent(app);
    const work = startWork(bench);
    await until(() => checks.judged.length === 1);
    if (trunkMoves) {
      await plan(app, first, oneStep);
      await work.lookAgain();
      await untilMerged(app, first);
    }
    await plan(app, second, oneStep);
    await work.lookAgain();
    expect(await statusesOf(app, urgent, second)).toEqual(["checking", "running"]);
    const roundsBefore = app.world.rounds.length;

    checks.onChecks = () => left.shift() ?? { kind: "passed" };
    checks.letGo();
    await untilMerged(app, urgent);
    expect(streamsStopped(app)).toEqual([second]);
    expect((await statusesOf(app, second))[0]).not.toBe("merged");
    if (does !== undefined) expect(listSessions(app)).toContain(does);
    if (trunkMoves) expect(app.world.rounds[roundsBefore]?.ref.stream).toBe(urgent);

    await work.working;
    expect(listSessions(app)).toContain("second implement 1 goes on");
    expect(entriesInOrder(app).slice(-2)).toEqual([urgent, second]);
    expect((await typesOf(app, second)).filter((type) => type === "PlaceGiven")).toHaveLength(1);
    expect(mostAtOnce()).toBe(1);
  });
});

describe("the work of the others while an urgent stream waits for the remote", () => {
  it("goes on in the place that is free, and nothing of it is ended for the wait", async () => {
    const checks = new FakeChecks();
    const bench = appWithPlaces(1, { project, checks });
    const { app } = bench;
    checks.holdNext(1);
    await askUrgent(app);
    const work = startWork(bench);
    await until(() => checks.judged.length === 1);
    await plan(app, second, oneStep);
    await work.lookAgain();
    await untilMerged(app, second);
    expect(app.world.stopped).toEqual([]);
    checks.letGo();
    await letWorkSettle();
    await work.working;
    expect(await statusesOf(app, urgent, second)).toEqual(["merged", "merged"]);
  });
});
