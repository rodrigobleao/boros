import { EffectIdSchema, EffectSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../../log/history.ts";
import type { PendingEffect, StoredEvent } from "../../ports.ts";
import type { ProjectConfig } from "../../project/project.ts";
import { TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { workOnStream } from "../../testing/owed-rounds.ts";
import { landOnce } from "../../testing/refused-on-newer-trunk.ts";
import { historyOf, stream } from "../../testing/requests.ts";
import {
  ABOUT_MEND,
  REFUSED_OVER_THE_PRICE,
  roundsOfWrongChanges,
  shopWhereMend,
  wentWhole,
} from "../../testing/shop-with-short-mend.ts";
import { isRoundOfWrongChanges, PROJECT_WITH_SHORT_MENDS } from "../../testing/short-mends.ts";
import { timesOfFakeGates } from "../../testing/times-of-gates.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { carryOutGates } from "../carry-out-gates.ts";

type GatesAsked = { readonly purpose: "step" | "integration"; readonly mendOpen?: true };
type Parts = Parameters<typeof testApplication>[0];

async function carryOutGatesOver(
  history: readonly StoredEvent[],
  asked: GatesAsked,
  { project = PROJECT_WITH_SHORT_MENDS, ...parts }: Parts & { project?: ProjectConfig },
) {
  const store = new MemoryStore();
  await store.transaction((tx) => tx.append(history));
  const gates: PendingEffect = {
    id: EffectIdSchema.parse("gates-asked-again"),
    stream,
    origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
    effect: EffectSchema.parse({ kind: "RunGates", ask: 9, ...asked }),
  };
  const next = testApplication({ ...parts, store, project });
  await next.workspaces.prepare(project, stream);
  return carryOutGates(next, project, gates, asked);
}

it("the gates of a rebase try no short mend, since a pass of theirs may not stand for the round at the remote", async () => {
  const { world, checks, app } = shopWhereMend();
  const { onReview } = world;
  world.onReview = (request) => {
    landOnce(world, "notes.txt", "from elsewhere\n");
    return onReview(request);
  };
  checks.onChecks = () => (checks.judged.length === 2 ? REFUSED_OVER_THE_PRICE : { kind: "passed" });
  await workOnStream(app);
  const history = await historyOf(app, stream);
  const opened = history.findIndex(({ body }) => body.type === "ShortMendOpened");
  const upToOpening = history.slice(0, opened + 1);
  expect(stateOf(upToOpening)).toMatchObject({ status: "reverifying", openMend: {} });
  const tried = roundsOfWrongChanges(app).length;

  const asked = { purpose: "integration", mendOpen: true } as const;
  expect(await carryOutGatesOver(upToOpening, asked, { world })).toStrictEqual({
    type: "ReportLocalGatesPassed",
    times: timesOfFakeGates("tests"),
  });
  expect(roundsOfWrongChanges(app)).toHaveLength(tried);
});

describe("the gates of a step whose run mended a refusal", () => {
  async function workUpToMend() {
    const { world, app } = shopWhereMend();
    await workOnStream(app);
    const history = await historyOf(app, stream);
    const upToMend = history.slice(0, history.findLastIndex(({ body }) => body.type === "RunSucceeded") + 1);
    expect(stateOf(upToMend)).toMatchObject({ status: "verifying", openMend: {} });
    const tried = roundsOfWrongChanges(app).length;
    const countTriedSince = () => roundsOfWrongChanges(app).length - tried;
    return { world, upToMend, countTriedSince, troubles: new RecordedTroubles() };
  }
  const told = { purpose: "step", mendOpen: true } as const;

  it("try the mend only when they were told that one is open, since only then is its round known to be theirs", async () => {
    const { world, upToMend, countTriedSince } = await workUpToMend();
    const untold = await carryOutGatesOver(upToMend, { purpose: "step" }, { world });
    expect(untold).toMatchObject({ type: "ReportGates", outcome: { kind: "passed" } });
    expect(untold).not.toHaveProperty("outcome.mendWent");
    expect(countTriedSince()).toBe(0);

    const answer = await carryOutGatesOver(upToMend, told, { world });
    expect(answer).toMatchObject({ type: "ReportGates", outcome: { mendWent: { kind: "short" } } });
    expect(countTriedSince()).toBe(1);
  });

  it("say how long the gates took, and nothing of the command that tried the mend, which is no gate", async () => {
    const { world, upToMend, countTriedSince } = await workUpToMend();
    const answer = await carryOutGatesOver(upToMend, told, { world });
    expect(countTriedSince()).toBe(1);
    expect(answer).toMatchObject({ outcome: { kind: "passed", times: timesOfFakeGates("tests") } });
  });

  it("say that it could not be tried, which is no trouble, when the project names no checks any more", async () => {
    const { world, upToMend, countTriedSince, troubles } = await workUpToMend();
    const parts = { world, troubles, project: TEST_PROJECT };
    expect(await carryOutGatesOver(upToMend, told, parts)).toMatchObject({
      type: "ReportGates",
      outcome: { kind: "passed", mendWent: wentWhole("could_not_be_tried") },
    });
    expect(countTriedSince()).toBe(0);
    expect(troubles.lastToldOf(ABOUT_MEND)).toEqual([]);
  });

  it("say that it could not be tried, which is no trouble, when nothing is kept of how the command ended", async () => {
    const { world, upToMend, countTriedSince, troubles } = await workUpToMend();
    world.onGate = (_gate, _seen, request) =>
      isRoundOfWrongChanges(request) ? { kind: "refused", printed: "1 left" } : { kind: "passed" };
    world.evidenceOfFailedGate = async () => undefined;
    expect(await carryOutGatesOver(upToMend, told, { world, troubles })).toMatchObject({
      type: "ReportGates",
      outcome: { kind: "passed", mendWent: wentWhole("could_not_be_tried") },
    });
    expect(countTriedSince()).toBe(1);
    expect(troubles.lastToldOf(ABOUT_MEND)).toEqual([]);
  });
});
