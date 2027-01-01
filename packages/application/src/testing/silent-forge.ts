import type { CommitId, GateOutcome, Instant, Policy } from "@boros/kernel";
import type { IsWaitGivenUp } from "../agent/closing.ts";
import { ForgeGaveNoAnswer, type HearAnsweredLook, type TrunkJudgement } from "../gates/remote-checks.ts";
import type { Clock, PendingEffect, WorkStore } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { PROJECT_CHECKED_AFTER_EVERY_STEP, PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { FakeChecks } from "./checks.ts";
import { handClock, sequentialIds } from "./clocks.ts";
import { FakeWorld, TEST_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { RecordedTroubles } from "./troubles.ts";

export const CALL_WITHOUT_ANSWER =
  "GET /repos/acme/shop/commits/1/check-runs got no answer: its time ran out.";

export type StageOfWait = "work" | "entry" | "trunk";

type FailedRead = { readonly stage: StageOfWait; readonly commit: CommitId; readonly at: Instant };

type Outside = { readonly world: FakeWorld; readonly store: WorkStore; readonly clock: Clock };

export class ForgeThatFallsSilent extends FakeChecks {
  readonly failedReads: FailedRead[] = [];
  failureAt: (stage: StageOfWait) => Error | undefined = () => undefined;
  private readonly parts: Outside;

  constructor(parts: Outside) {
    super();
    this.parts = parts;
  }

  fallSilentAt(...silentStages: StageOfWait[]): void {
    this.failureAt = (stage) =>
      silentStages.includes(stage) ? new ForgeGaveNoAnswer(CALL_WITHOUT_ANSWER) : undefined;
  }

  answerAgain(): void {
    this.failureAt = () => undefined;
  }

  override async judge(
    project: ProjectConfig,
    commit: CommitId,
    _isGivenUp?: IsWaitGivenUp,
    hearAnsweredLook?: HearAnsweredLook,
  ): Promise<GateOutcome> {
    const files = this.parts.world.memory.repository.filesOf(commit);
    const isAtEntry = (await readPendingEffects(this.parts)).some(
      ({ stream, effect }) =>
        effect.kind === "AwaitChecks" && effect.purpose === "integration" && files.has(`src/${stream}.ts`),
    );
    return this.answerUnlessFailing(isAtEntry ? "entry" : "work", project, commit, hearAnsweredLook);
  }

  override async judgeTrunk(
    project: ProjectConfig,
    commit: CommitId,
    _isGivenUp?: IsWaitGivenUp,
    hearAnsweredLook?: HearAnsweredLook,
  ): Promise<TrunkJudgement> {
    await this.answerUnlessFailing("trunk", project, commit, hearAnsweredLook);
    return { kind: "passed" };
  }

  private async answerUnlessFailing(
    stage: StageOfWait,
    project: ProjectConfig,
    commit: CommitId,
    hearAnsweredLook: HearAnsweredLook = () => {},
  ): Promise<GateOutcome> {
    const hearUnlessFailing = () => (this.failureAt(stage) ? undefined : hearAnsweredLook());
    const outcome = await super.judge(project, commit, undefined, hearUnlessFailing);
    const failure = this.failureAt(stage);
    if (failure === undefined) return outcome;
    this.failedReads.push({ stage, commit, at: this.parts.clock.now() });
    throw failure;
  }
}

type ShopAtForge = {
  readonly project?: ProjectConfig;
  readonly policy?: Policy;
  readonly doesTrunkMove?: boolean;
};

export function shopAtSilentForge({
  project = PROJECT_CHECKED_ONCE_WHOLE,
  policy = TEST_POLICY,
  doesTrunkMove = false,
}: ShopAtForge = {}) {
  const world = new FakeWorld();
  const clock = handClock();
  const store = new MemoryStore();
  const checks = new ForgeThatFallsSilent({ world, store, clock });
  const troubles = new RecordedTroubles();
  const { repository } = world.memory;
  world.onIntegrate = () => {
    if (doesTrunkMove && repository.trunk === FakeWorld.commit(0))
      repository.land("notes.txt", "from elsewhere\n");
    return undefined;
  };
  const parts = { world, clock, checks, troubles, project, policy, store };
  const startBoros = (name = "first") => testApplication({ ...parts, ids: sequentialIds(name) });
  return { ...parts, startBoros, app: startBoros() };
}

export const WAITS_FOR_FORGE = [
  {
    wait: "the wait of a step",
    stage: "work",
    effect: { kind: "AwaitChecks", purpose: "step" },
    status: "verifying",
    project: PROJECT_CHECKED_AFTER_EVERY_STEP,
    doesTrunkMove: false,
  },
  {
    wait: "the wait of a change",
    stage: "work",
    effect: { kind: "AwaitChecks", purpose: "change" },
    status: "checking",
    project: PROJECT_CHECKED_ONCE_WHOLE,
    doesTrunkMove: false,
  },
  {
    wait: "the wait at the entry",
    stage: "entry",
    effect: { kind: "AwaitChecks", purpose: "integration" },
    status: "reverifying",
    project: PROJECT_CHECKED_ONCE_WHOLE,
    doesTrunkMove: true,
  },
  {
    wait: "the wait for the trunk after an entry",
    stage: "trunk",
    effect: { kind: "ReadTrunk" },
    status: "merged",
    project: PROJECT_CHECKED_ONCE_WHOLE,
    doesTrunkMove: false,
  },
] as const;

export function shopSilentAt({ stage, project, doesTrunkMove }: (typeof WAITS_FOR_FORGE)[number]) {
  const shop = shopAtSilentForge({ project, doesTrunkMove });
  shop.checks.fallSilentAt(stage);
  return shop;
}

export function readPendingEffects({ store }: { readonly store: WorkStore }): Promise<PendingEffect[]> {
  return store.transaction((tx) => tx.pendingEffects());
}

export async function readOnlyPendingEffect(app: TestApplication): Promise<PendingEffect> {
  const [only, ...others] = await readPendingEffects(app);
  if (!only || others.length > 0) throw new Error("There is not one effect that waits.");
  return only;
}
