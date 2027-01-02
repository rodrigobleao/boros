import {
  type CommitId,
  judgeMend,
  type OpenMend,
  type TriedMendWent,
  VARIABLE_OF_WRONG_CHANGES,
  type WrongChangesToTryAgain,
} from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import { nameRoundOfWrongChanges } from "../agent/work.ts";
import { runRoundOnThisMachine } from "../installation/run-round-on-this-machine.ts";
import { stateOf } from "../log/history.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import type { Application, GateRequest, PendingEffect } from "../ports.ts";
import { listFilesRunByName } from "../project/files-run-by-name.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { GateEvidence } from "./gate-runner.ts";

const EXIT_CODE_OF_WRONG_CHANGE_STILL_UNNOTICED = 1;
const COULD_NOT_BE_TRIED = { kind: "whole", why: { kind: "could_not_be_tried" } } as const;
const STILL_UNNOTICED = { kind: "whole", why: { kind: "still_unnoticed" } } as const;

type JudgedByGates = { readonly candidate: CommitId; readonly request: GateRequest };

async function findOpenMend(
  { store }: Pick<Application, "store">,
  { stream, effect }: PendingEffect,
): Promise<OpenMend | undefined> {
  if (!("mendOpen" in effect)) return undefined;
  return store.transaction(async (tx) => {
    const state = stateOf(await tx.eventsOf(stream));
    return state.status === "verifying" ? state.openMend : undefined;
  });
}

function didRefuseForUnnoticedChange(evidence: GateEvidence | undefined): boolean {
  return (
    evidence?.kind === "failed" &&
    evidence.ending.kind === "exited" &&
    evidence.ending.exitCode === EXIT_CODE_OF_WRONG_CHANGE_STILL_UNNOTICED
  );
}

async function tryOpenMendHere(
  app: Pick<Application, "store" | "clock" | "workspaces" | "gates" | "policy" | "troubles">,
  project: ProjectConfig,
  pending: PendingEffect,
  { commit: since, lines }: OpenMend,
  { candidate, request }: JudgedByGates,
): Promise<TriedMendWent> {
  const wrongChanges = project.checks?.wrongChanges;
  const runByName = listFilesRunByName([
    ...project.setup,
    ...project.gates,
    ...(wrongChanges ? [wrongChanges] : []),
  ]);
  const files = await app.workspaces.filesChangedSince(project, { since, candidate });
  const judged = judgeMend(files, app.policy.risk, runByName);
  if (judged.kind !== "only_adds_to_tests") return { kind: "whole", why: { kind: judged.kind } };
  if (wrongChanges === undefined) return COULD_NOT_BE_TRIED;
  const asked: WrongChangesToTryAgain = { refusedLines: lines, changedPaths: [...judged.paths] };
  const round: GateRequest = {
    ...request,
    ref: nameRoundOfWrongChanges(pending),
    gates: [{ ...wrongChanges, certain: false }],
    environment: { ...request.environment, [VARIABLE_OF_WRONG_CHANGES]: JSON.stringify(asked) },
  };
  if ((await runRoundOnThisMachine(app, round)).kind === "passed") return { kind: "short" };
  const evidence = await app.gates.evidenceOfFailedGate(round);
  return didRefuseForUnnoticedChange(evidence) ? STILL_UNNOTICED : COULD_NOT_BE_TRIED;
}

export async function judgeOpenMend(
  app: Pick<Application, "store" | "clock" | "workspaces" | "gates" | "policy" | "troubles">,
  project: ProjectConfig,
  pending: PendingEffect,
  judged: JudgedByGates,
): Promise<TriedMendWent | undefined> {
  const mend = await findOpenMend(app, pending);
  if (mend === undefined) return undefined;
  const about = `the short mend of the stream ${pending.stream}`;
  const subject = subjectThatEnded(about);
  try {
    const went = await tryOpenMendHere(app, project, pending, mend, judged);
    app.troubles.tell(subject, []);
    return went;
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    app.troubles.tell(subject, [
      `${about} could not be tried on this machine, and the checks at the remote judge it: ${saidBy(failure)}`,
    ]);
    return COULD_NOT_BE_TRIED;
  }
}
