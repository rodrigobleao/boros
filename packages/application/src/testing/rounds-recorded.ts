import { type CommitId, type EffectId, type Policy, PolicySchema, type StreamEvent } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { readLineOfRounds, type SentRound } from "../sending/line-of-rounds.ts";
import { ChecksWithTrunkReadApart } from "./checked-projects.ts";
import { FakeWorld, TEST_POLICY, type TestApplication } from "./fakes.ts";

export const policyWithGates = (gates: object, policy: Policy = TEST_POLICY): Policy =>
  PolicySchema.parse({ ...policy, gates: { ...policy.gates, ...gates } });

export const SENDS_IN_ORDER: Policy = policyWithGates({ sendChecksInOrder: true });

type ChecksSent = Extract<StreamEvent, { type: "ChecksSent" }>;

export function sendingsRecordedIn(history: readonly StoredEvent[]): ChecksSent[] {
  return history.flatMap(({ body }) => (body.type === "ChecksSent" ? [body] : []));
}

export type OfferToRemote = {
  readonly round: EffectId | undefined;
  readonly commit: CommitId;
  readonly recorded: readonly ChecksSent[];
  readonly readAsSent: readonly SentRound[];
};

export function watchOffersToRemote(app: TestApplication): readonly OfferToRemote[] {
  const offers: OfferToRemote[] = [];
  const { offer } = app.world;
  app.world.offer = async (project, stream, commit) => {
    const seen = await app.store.transaction(async (tx) => {
      const awaited = (await tx.pendingEffects()).findLast(
        (pending) => pending.stream === stream && pending.effect.kind === "AwaitChecks",
      );
      const origin = { organization: project.organization, project: project.id };
      const { sent } = await readLineOfRounds(app, tx, origin);
      const recorded = sendingsRecordedIn(await tx.eventsOf(stream));
      return { round: awaited?.id, recorded, readAsSent: sent };
    });
    offers.push({ ...seen, commit });
    return offer(project, stream, commit);
  };
  return offers;
}

const FILES_THAT_ENTER_WHILE_CHECKS_GO_ON = ["notes.txt", "prices.txt"];

export function trunkMovingAtEachPurpose(files: readonly string[] = FILES_THAT_ENTER_WHILE_CHECKS_GO_ON) {
  const world = new FakeWorld();
  const checks = new ChecksWithTrunkReadApart();
  const { repository } = world.memory;
  checks.onChecks = (commit) => {
    const next = files.find((path) => !repository.filesOf(commit).has(path));
    if (next !== undefined && !repository.filesOf(world.trunk).has(next))
      repository.land(next, "from elsewhere\n");
    return { kind: "passed" };
  };
  return { world, checks };
}
