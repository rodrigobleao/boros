import { type CommitId, type EffectId, type Instant, InstantSchema, MS_PER_MINUTE } from "@boros/kernel";
import { isStillPending } from "../agent/work.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import {
  type CheckOnTrunk,
  isCheckNamed,
  isRedCheck,
  type NameOfCheckOnTrunk,
  type RedCheck,
} from "../merge/check-on-trunk.ts";
import { endTurnOfStream } from "../merge/entry-line.ts";
import type { Application, PendingEffect, StoredEvent, WorkTransaction } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { nameRoundSentAnew } from "../sending/name-of-round.ts";
import { askTrunk, dueToAskAgainAt, findCheckOrAskTrunk } from "./ask-trunk.ts";
import { type GateRefusal, isCertainCheck } from "./remote-checks.ts";

export const TRUNK_LOOK_INTERVAL_MS = MS_PER_MINUTE;

export type NextOfWaitForTrunk =
  | { readonly kind: "look"; readonly at: Instant }
  | { readonly kind: "return"; readonly from: NameOfCheckOnTrunk }
  | { readonly kind: "turn_ended" };

export type WaitForTrunk = { readonly type: "WaitForTrunk"; readonly next: NextOfWaitForTrunk };

export type TrunkUnderRefusal =
  | { readonly kind: "red_before_stream"; readonly red: RedCheck }
  | { readonly kind: "waits"; readonly wait: WaitForTrunk };

type RefusedCommit = {
  readonly refusal: GateRefusal;
  readonly sent: CommitId;
  readonly judged: CommitId;
  readonly history: readonly StoredEvent[];
  readonly takesTurnInLine: boolean;
};

function lookAgainAtOnce({ clock }: Pick<Application, "clock">): WaitForTrunk {
  return { type: "WaitForTrunk", next: { kind: "look", at: clock.now() } };
}

function lookAgainWhenDue(app: Application, red: RedCheck): WaitForTrunk {
  const nextLook = app.clock.now() + TRUNK_LOOK_INTERVAL_MS;
  const at = InstantSchema.parse(Math.min(nextLook, dueToAskAgainAt(app, red)));
  return { type: "WaitForTrunk", next: { kind: "look", at } };
}

type WhoWaits = Pick<CheckOnTrunk, "waiting" | "returned">;

async function changeWhoWaitsForCheck(
  tx: Pick<WorkTransaction, "checksOnTrunkOf" | "keepCheckOnTrunk">,
  { origin }: PendingEffect,
  name: NameOfCheckOnTrunk,
  change: (who: WhoWaits) => Partial<WhoWaits>,
): Promise<void> {
  const checks = await tx.checksOnTrunkOf(origin);
  for (const check of checks.filter((each) => isCheckNamed(each, name)))
    await tx.keepCheckOnTrunk({ ...check, ...change(check) });
}

function joinWaitForTrunk(app: Application, pending: PendingEffect, red: RedCheck): Promise<void> {
  return app.store.transaction(async (tx) => {
    if (!(await isStillPending(tx, pending))) return;
    await changeWhoWaitsForCheck(tx, pending, red, ({ waiting }) => ({ waiting: [...waiting, pending.id] }));
  });
}

export async function leaveWaitForTrunk(
  tx: Pick<WorkTransaction, "checksOnTrunkOf" | "keepCheckOnTrunk">,
  { id, origin }: PendingEffect,
): Promise<void> {
  for (const check of await tx.checksOnTrunkOf(origin))
    await tx.keepCheckOnTrunk({ ...check, waiting: check.waiting.filter((each) => each !== id) });
}

export async function settleWaitForTrunk(
  tx: Pick<
    WorkTransaction,
    "checksOnTrunkOf" | "keepCheckOnTrunk" | "knownOfEntryBatchIn" | "postponeEffect"
  >,
  pending: PendingEffect,
  next: NextOfWaitForTrunk,
): Promise<void> {
  switch (next.kind) {
    case "look":
      return tx.postponeEffect(pending.id, next.at);
    case "return":
      await changeWhoWaitsForCheck(tx, pending, next.from, ({ waiting, returned }) => ({
        waiting: waiting.filter((id) => id !== pending.id),
        returned: [...returned, pending.id],
      }));
      return tx.postponeEffect(pending.id);
    case "turn_ended":
      return endTurnOfStream(tx, pending);
  }
}

async function hasTrunkMovedFrom(
  app: Application,
  project: ProjectConfig,
  trunk: CommitId,
): Promise<boolean> {
  const about = `the trunk of the project ${project.id} that streams wait for`;
  const subject = subjectThatEnded(about);
  try {
    const head = await app.workspaces.trunkHead(project);
    app.troubles.tell(subject, []);
    return head !== trunk;
  } catch (failure) {
    // why: a wait may last for days, and three readings of the remote that failed in that time would park the stream; held by "goes on waiting when the remote cannot be read, however often, and says so"
    app.troubles.tell(subject, [`${about} could not be read, and is read again: ${saidBy(failure)}`]);
    return false;
  }
}

export async function goOnWaitingForTrunk(
  app: Application,
  project: ProjectConfig,
  check: CheckOnTrunk,
): Promise<WaitForTrunk> {
  if (!isRedCheck(check) || (await hasTrunkMovedFrom(app, project, check.trunk)))
    return { type: "WaitForTrunk", next: { kind: "return", from: check } };
  if (dueToAskAgainAt(app, check) > app.clock.now()) return lookAgainWhenDue(app, check);
  await askTrunk(app, project, check, check);
  return lookAgainAtOnce(app);
}

export function nameRoundAfterWaits(
  app: Pick<Application, "ids">,
  pending: PendingEffect,
  checks: readonly CheckOnTrunk[],
): EffectId | undefined {
  const passedSince = checks.filter((check) => !isRedCheck(check) && check.returned.includes(pending.id));
  return nameRoundSentAnew(app, pending, passedSince.length);
}

export async function findRedTrunkUnderRefusal(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  { refusal, sent, judged, history, takesTurnInLine }: RefusedCommit,
): Promise<TrunkUnderRefusal | undefined> {
  const { gate, trunkUnder } = refusal;
  if (trunkUnder === undefined || isCertainCheck(project, gate)) return undefined;
  const { stream } = pending;
  const check = await findCheckOrAskTrunk(app, project, { stream, gate, trunkUnder });
  if (check === undefined || !isRedCheck(check)) return undefined;
  const isAskedForSince = history.findIndex(({ meta }) => meta.occurredAt > check.foundAt) === 0;
  if (isAskedForSince) return { kind: "red_before_stream", red: check };
  if ((await app.workspaces.trunkHead(project)) === trunkUnder) {
    await joinWaitForTrunk(app, pending, check);
    return { kind: "waits", wait: lookAgainWhenDue(app, check) };
  }
  // why: a change that clashes with the newer trunk stays on the old one, and would be judged there for ever; held by "counts the refusal of a change that clashes with the trunk that moved"
  if ((await app.workspaces.onTrunk(project, stream, sent)) === judged) return undefined;
  if (takesTurnInLine)
    return { kind: "waits", wait: { type: "WaitForTrunk", next: { kind: "return", from: check } } };
  return { kind: "waits", wait: lookAgainAtOnce(app) };
}

export function describeRedTrunk({ trunk, gate, printed }: RedCheck): string {
  return `The trunk at ${trunk} is refused by the same check, ${gate}, without the change of this stream, and what it printed there ends so:\n${printed}`;
}
