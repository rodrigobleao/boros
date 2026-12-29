import type { Answer, CommitId, StreamId } from "@boros/kernel";
import { stateOf } from "../log/history.ts";
import type { Application, PendingEffect, StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { cutDetailToReportLength, nameStepsThatWroteRefusedLines, withCertainty } from "./carry-out-gates.ts";
import { listUnheldGates, requestUnheldGatesInCopy } from "./gate-request.ts";
import { isSealedByBoros } from "./sealed-commit.ts";

function readHistory({ store }: Pick<Application, "store">, stream: StreamId): Promise<StoredEvent[]> {
  return store.transaction((tx) => tx.eventsOf(stream));
}

export function havePassedAtEntry(
  history: readonly StoredEvent[],
  commit: CommitId,
  names: readonly string[],
): boolean {
  return history.some(
    ({ body }) =>
      body.type === "GatesPassed" &&
      body.purpose === "entry" &&
      body.commit === commit &&
      names.every((name) => body.gates?.includes(name)),
  );
}

export async function areEntryGatesDue(
  app: Pick<Application, "store">,
  project: ProjectConfig,
  stream: StreamId,
  commit: CommitId,
): Promise<boolean> {
  const unheld = listUnheldGates(project);
  if (unheld.length === 0) return false;
  const names = unheld.map(({ name }) => name);
  return !havePassedAtEntry(await readHistory(app, stream), commit, names);
}

async function findSealedHeadToEnter(
  app: Pick<Application, "store" | "workspaces">,
  project: ProjectConfig,
  stream: StreamId,
): Promise<CommitId> {
  const history = await readHistory(app, stream);
  const state = stateOf(history);
  if (state.status !== "proving")
    throw new Error(`The stream ${stream} no longer waits for its last gates before the trunk.`);
  const found = await app.workspaces.streamHead(project, stream);
  if (found === state.head && isSealedByBoros(history, found)) return found;
  throw new Error(
    `The branch of the stream ${stream} is at the commit ${found}. boros did not seal it as the change that enters the trunk, so no unheld gate was started.`,
  );
}

export async function carryOutEntryGates(
  app: Pick<Application, "store" | "workspaces" | "gates" | "troubles">,
  project: ProjectConfig,
  { stream, id }: PendingEffect,
): Promise<Answer> {
  const gates = listUnheldGates(project).map(({ name }) => name);
  if (gates.length === 0) return { type: "ReportGates", outcome: { kind: "passed", gates } };
  const ref = { stream, id };
  // why: forgetting takes away the mark of a round that was told to stop, so the log is read after it; held by "never starts them for a stream that is told to stop while its round is made ready"
  await app.gates.forgetRound(ref);
  const commit = await findSealedHeadToEnter(app, project, stream);
  const path = await app.workspaces.export(project, stream, commit);
  const request = requestUnheldGatesInCopy(project, { ref, workspace: { stream, path } });
  const ending = await app.gates.runRound(request);
  if (ending.kind === "passed") return { type: "ReportGates", outcome: { kind: "passed", commit, gates } };
  const answered = withCertainty(ending, request.gates);
  const outcome =
    answered.kind === "failed"
      ? await nameStepsThatWroteRefusedLines(
          app,
          project,
          stream,
          { judged: commit, history: await readHistory(app, stream) },
          answered,
        )
      : answered;
  return { type: "ReportGates", outcome: cutDetailToReportLength(outcome) };
}
