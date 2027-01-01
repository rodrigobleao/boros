import {
  EffectIdSchema,
  type GateOutcome,
  InstantSchema,
  isTrunkSuspected,
  MAX_GATE_DETAIL_CHARS,
  MS_PER_MINUTE,
  type RemoteRefusal,
} from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import { START_OF_LOG } from "../log/cursor.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import {
  type CheckOnTrunk,
  findCheckNamed,
  type NameOfCheckOnTrunk,
  type RedCheck,
} from "../merge/check-on-trunk.ts";
import type { Application } from "../ports.ts";
import { originOfProject } from "../project/origin-of-project.ts";
import type { ProjectConfig } from "../project/project.ts";
import { replaceLinesThatHoldKeys } from "../shared/lines-that-hold-keys.ts";
import { ForgeGaveNoAnswer } from "./remote-checks.ts";

type AskedOfTrunk = Omit<Exclude<CheckOnTrunk, RedCheck>, "kind">;

export function dueToAskAgainAt({ policy }: Pick<Application, "policy">, { askedAt }: RedCheck) {
  return InstantSchema.parse(askedAt + policy.revisit.afterMinutes * MS_PER_MINUTE);
}

async function judgeTrunkAnew(
  app: Application,
  project: ProjectConfig,
  { trunk, gate }: NameOfCheckOnTrunk,
  timesAsked: number,
): Promise<GateOutcome | undefined> {
  const about = `the check ${gate} on the trunk of the project ${project.id}`;
  const subject = subjectThatEnded(about);
  try {
    const round = EffectIdSchema.parse(app.ids.of(JSON.stringify([project.id, gate, timesAsked])));
    const offered = await app.workspaces.offerTrunk(project, trunk, round);
    const outcome = await app.checks.judge(project, offered);
    app.troubles.tell(subject, []);
    return outcome;
  } catch (failure) {
    if (failure instanceof WaitGivenUp || failure instanceof ForgeGaveNoAnswer) throw failure;
    app.troubles.tell(subject, [
      `Whether ${about} refuses the commit ${trunk} by itself could not be told, so what was known of it stands: ${saidBy(failure)}`,
    ]);
    return undefined;
  }
}

function readAnswerOfTrunk(
  app: Pick<Application, "clock">,
  asked: AskedOfTrunk,
  before: RedCheck | undefined,
  outcome: GateOutcome | undefined,
): CheckOnTrunk | undefined {
  if (outcome?.kind === "passed") return { kind: "passed", ...asked };
  const askedAt = app.clock.now();
  if (outcome?.kind === "failed" && outcome.gate === asked.gate) {
    const printed = replaceLinesThatHoldKeys(outcome.detail).slice(-MAX_GATE_DETAIL_CHARS);
    return { kind: "red", ...asked, foundAt: before?.foundAt ?? askedAt, askedAt, printed };
  }
  return before && { ...before, ...asked, askedAt };
}

export async function askTrunk(
  app: Application,
  project: ProjectConfig,
  { trunk, gate }: NameOfCheckOnTrunk,
  before?: RedCheck,
): Promise<CheckOnTrunk | undefined> {
  const name = { trunk, gate };
  const origin = originOfProject(project);
  const timesAsked = before?.timesAsked ?? 0;
  const outcome = await judgeTrunkAnew(app, project, name, timesAsked);
  return app.store.transaction(async (tx) => {
    const known = findCheckNamed(await tx.checksOnTrunkOf(origin), name);
    // why: two streams may ask the same at once, and the later of the two answers would say that the trunk is red since a later instant; held by "asks the forge about one commit when two streams wait for the same answer, and keeps the first of the two"
    if (known !== undefined && known.timesAsked > timesAsked) return known;
    const kept = { waiting: known?.waiting ?? [], returned: known?.returned ?? [], told: known?.told };
    const asked = { ...origin, ...name, timesAsked: timesAsked + 1, ...kept };
    const answered = readAnswerOfTrunk(app, asked, before, outcome);
    if (answered) await tx.keepCheckOnTrunk(answered);
    return answered;
  });
}

export async function findCheckOrAskTrunk(
  app: Application,
  project: ProjectConfig,
  refusal: RemoteRefusal,
): Promise<CheckOnTrunk | undefined> {
  const name = { trunk: refusal.trunkUnder, gate: refusal.gate };
  const origin = originOfProject(project);
  const { known, isSuspected } = await app.store.transaction(async (tx) => {
    const known = findCheckNamed(await tx.checksOnTrunkOf(origin), name);
    if (known) return { known };
    const log = await tx.eventsAfter(origin, START_OF_LOG, await tx.lastCursor());
    const events = log.map(({ event }) => event);
    return { isSuspected: isTrunkSuspected(events, refusal) };
  });
  return isSuspected ? askTrunk(app, project, name) : known;
}
