import {
  type CommitId,
  type Effect,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  type TrunkOutcome,
} from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import type { GiveUpIfPaused } from "../agent/waits-under-pause.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { saidBy } from "../log/troubles.ts";
import type { Application, PendingEffect } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import { keepBeginningOfFailure } from "../shared/lines-that-hold-keys.ts";
import { cutDetailToReportLength } from "./carry-out-gates.ts";

async function judgeTrunkAtCommit(
  app: Application,
  project: ProjectConfig,
  commit: CommitId,
): Promise<TrunkOutcome> {
  try {
    const judged = await app.checks.judgeTrunk(project, commit);
    // why: a refusal longer than the log holds would never be recorded; held by "is red when a check printed more than the log holds, with its first line and the end of what it printed"
    const outcome = cutDetailToReportLength(judged, MAX_REMOTE_REFUSAL_DETAIL_CHARS);
    if (outcome.kind === "passed") return outcome;
    return { kind: "refused", gate: outcome.gate, detail: outcome.detail };
  } catch (error) {
    if (error instanceof WaitGivenUp) throw error;
    return { kind: "unread", why: keepBeginningOfFailure(saidBy(error)) };
  }
}

export async function readTrunkAfterEntry(
  app: Application,
  project: ProjectConfig,
  pending: PendingEffect,
  effect: Extract<Effect, { kind: "ReadTrunk" }>,
  giveUpIfPaused: GiveUpIfPaused,
): Promise<undefined> {
  if (!project.checks) return undefined;
  const outcome = await judgeTrunkAtCommit(app, project, effect.commit);
  const meta = systemCommandMeta(app, pending.origin);
  const { commit, reading } = effect;
  await app.store.transaction(async (tx) => {
    await giveUpIfPaused(tx);
    await handleCommand(app, tx, meta, pending.stream, { type: "ReportTrunk", commit, reading, outcome });
  });
  return undefined;
}
