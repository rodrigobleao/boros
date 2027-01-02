import type { CommitId, GateOutcome } from "@boros/kernel";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import type { GateRequest } from "../ports.ts";
import { ProjectConfigSchema, type ProjectDirectory } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { handNews } from "./beside-lasting-run.ts";
import { type HandClock, handClock, sequentialIds } from "./clocks.ts";
import { FakeDisk } from "./disk.ts";
import { benchWithEntryGate, type EntryBench, PROJECT_WITH_ENTRY_GATE } from "./entry-gates.ts";
import type { FakeEnding, TestApplication } from "./fakes.ts";
import { namesOfGatesIn } from "./rehearsals.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream, until } from "./requests.ts";
import { ofBlog, planInBlog } from "./stopped-queues.ts";

const [unheldGate, ...heldGates] = PROJECT_WITH_ENTRY_GATE.gates;

export const PROJECT_WHOSE_LAST_GATE_MAY_DOUBT = ProjectConfigSchema.parse({
  ...PROJECT_WITH_ENTRY_GATE,
  gates: [{ ...unheldGate, certain: false }, ...heldGates],
});

export const PASSED: GateOutcome = { kind: "passed" };
export const LAST_GATE_REFUSES: GateOutcome = { kind: "failed", gate: "sandbox", detail: "nothing held it" };
export const REMOTE_REFUSES_FOR_GOOD: GateOutcome = {
  kind: "failed",
  gate: "static",
  detail: "expected 2, got 3",
  certain: true,
};
export const REMOTE_REFUSES: GateOutcome = { kind: "failed", gate: "static", detail: "expected 2, got 3" };

export class SideAnsweredByHand {
  readonly askedAbout: CommitId[] = [];
  private readonly questions: PromiseWithResolvers<GateOutcome>[] = [];

  ask(commit: CommitId): Promise<GateOutcome> {
    const question = Promise.withResolvers<GateOutcome>();
    this.askedAbout.push(commit);
    this.questions.push(question);
    return question.promise;
  }

  private findQuestion(number: number): PromiseWithResolvers<GateOutcome> {
    const question = this.questions[number - 1];
    if (question === undefined) throw new Error(`The question ${number} was not asked.`);
    return question;
  }

  answer(number: number, outcome: GateOutcome = PASSED): void {
    this.findQuestion(number).resolve(outcome);
  }

  answerAllAskedSince(number: number): void {
    for (const each of this.questions.slice(number - 1)) each.resolve(PASSED);
  }

  fail(number: number): void {
    this.findQuestion(number).reject(new Error("It did not answer."));
  }

  untilAsked(times: number): Promise<void> {
    return until(() => this.askedAbout.length === times);
  }
}

export async function reportBothRoundsNext(app: TestApplication, { ref }: GateRequest): Promise<boolean> {
  return app.store.transaction(async (tx) => {
    const round = (await tx.pendingEffects()).find(({ id }) => id === ref.id);
    if (round?.effect.kind !== "RunGates" || round.effect.purpose !== "integration") return false;
    const { ask } = round.effect;
    const report = { type: "ReportLocalGatesPassed", ask, entryGatesNext: true } as const;
    await handleCommand(app, tx, systemCommandMeta(app, round.origin), round.stream, report);
    await tx.completeEffect(round.id);
    return true;
  });
}

export type WorkByHand = { readonly working: Promise<unknown>; readonly lookAgain: () => Promise<void> };

export type BothRoundsBench = EntryBench & {
  readonly clock: HandClock;
  readonly disk: FakeDisk;
  readonly remote: SideAnsweredByHand;
  readonly lastGates: SideAnsweredByHand;
  readonly dieAndLeaveNext: () => TestApplication;
  readonly dieAndStartAgain: () => WorkByHand;
};

type PartsOfBench = Parameters<typeof benchWithEntryGate>[1] & {
  readonly projects?: ProjectDirectory;
  readonly whenBothAreNext?: (bench: BothRoundsBench) => unknown;
};

export function benchWithBothRounds({
  whenBothAreNext,
  projects,
  ...more
}: PartsOfBench = {}): BothRoundsBench {
  const clock = handClock();
  const disk = new FakeDisk();
  const [remote, lastGates] = [new SideAnsweredByHand(), new SideAnsweredByHand()];
  const { app: alone, ...parts } = benchWithEntryGate([], { clock, disk, ...more });
  let hasDied = false;
  const { store: kept } = alone;
  const store: TestApplication["store"] = {
    close: () => kept.close(),
    transaction: (work) => (hasDied ? new Promise(() => {}) : kept.transaction(work)),
  };
  const app = { ...alone, store, projects: projects ?? alone.projects };
  const dieAndLeaveNext = () => {
    hasDied = true;
    return { ...app, store: kept, ids: sequentialIds("next") };
  };
  const dieAndStartAgain = () => workByHand(dieAndLeaveNext());
  const bench = { ...parts, app, clock, disk, remote, lastGates, dieAndLeaveNext, dieAndStartAgain };
  const { checks } = bench;
  const { world } = app;
  const { repository } = world.memory;
  const { onReview, onGates } = world;
  const trunkAtTheStart = world.trunk;
  world.onReview = (request) => {
    if (world.trunk === trunkAtTheStart) repository.land("notes.txt", "from elsewhere\n");
    return onReview(request);
  };
  const judge = checks.judge.bind(checks);
  checks.judge = (project, commit) =>
    repository.filesOf(commit).has("notes.txt") && repository.filesOf(commit).has("src/stream-1.ts")
      ? remote.ask(commit)
      : judge(project, commit);
  world.onGates = (request, isGivenUp) =>
    namesOfGatesIn(request).includes("sandbox") && request.workspace.stream === stream
      ? lastGates.ask(world.memory.headOf(request.workspace.stream))
      : onGates(request, isGivenUp);
  const runRound = world.runRound.bind(world);
  world.runRound = async (request, isGivenUp) => {
    const ending = await runRound(request, isGivenUp);
    if (await reportBothRoundsNext({ ...app, store: kept }, request)) await whenBothAreNext?.(bench);
    return ending;
  };
  return bench;
}

export function workByHand(app: TestApplication): WorkByHand {
  const news = handNews();
  const working = runUntilIdle(app, news.asked);
  const lookAgain = async () => {
    news.raise();
    await letWorkSettle();
  };
  return { working, lookAgain };
}

async function workUntilSideIsAsked(side: "remote" | "lastGates", parts: PartsOfBench) {
  const bench = benchWithBothRounds(parts);
  await plan(bench.app, stream, oneStep);
  const work = workByHand(bench.app);
  await bench[side].untilAsked(1);
  await letWorkSettle();
  return { ...bench, ...work };
}

export function workUntilRemoteIsAsked(parts: PartsOfBench = {}) {
  return workUntilSideIsAsked("remote", parts);
}

export function workUntilLastGatesAreAsked(parts: PartsOfBench = {}) {
  return workUntilSideIsAsked("lastGates", parts);
}

export async function planBlogWithRunHeld(app: TestApplication) {
  const run = Promise.withResolvers<FakeEnding>();
  const { onRun } = app.world;
  app.world.onRun = (request) => (request.workspace.stream === ofBlog ? run.promise : onRun(request));
  await planInBlog(app);
  const answer = { status: "outside", summary: "The machine has no compiler." };
  return { leavePlaceOfBlog: () => run.resolve({ kind: "answered", answer }) };
}

export function holdRunsFromNowOn({ world }: TestApplication) {
  const held = Promise.withResolvers<FakeEnding>();
  const { onRun } = world;
  const before = world.requests.length;
  world.onRun = () => held.promise;
  return {
    listRunsHeld: () => world.requests.slice(before).filter(({ purpose }) => purpose === "implement"),
    letRunsGoOn: () => {
      world.onRun = onRun;
      held.resolve({ kind: "succeeded", summary: "mended" });
    },
  };
}

export async function letStreamEnter(
  { app, remote, lastGates }: Pick<BothRoundsBench, "app" | "remote" | "lastGates">,
  since: { readonly remote: number; readonly lastGates: number },
): Promise<void> {
  await until(async () => {
    remote.answerAllAskedSince(since.remote);
    lastGates.answerAllAskedSince(since.lastGates);
    return (await statusOf(app, stream)).status === "merged";
  });
}
