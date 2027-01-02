import { findChecksAwaitedBy, findJobsToldStuckInRound, type JobsToldStuck } from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { logOf } from "../log/log.ts";
import { isEffectHeldByPause } from "../orders/pauses-of-project.ts";
import type { Application, PendingEffect, WorkTransaction } from "../ports.ts";
import type { JobsOfCommit, StuckJobsTold } from "./look-at-jobs-asked.ts";
import type { SendingOfRound } from "./record-checks-sent.ts";

type FindStuckJobs = (jobs: JobsOfCommit) => Promise<readonly string[]>;

type JobsSeen = { readonly jobs: JobsOfCommit; readonly look: StuckJobsTold };

function hasStuckRoundGoneOn({ stuckJobs }: JobsToldStuck, jobs: JobsOfCommit): boolean {
  if (jobs.kind === "not_listed") return false;
  const waiting = jobs.kind === "job_waits" ? jobs.waiting.map(({ name }) => name) : [];
  // why: a job may start and end between two readings, and is never seen running; held by "says that the round went on when its stuck job started and ended between two readings, though another one waits"
  return jobs.running > 0 || stuckJobs.some((name) => !waiting.includes(name));
}

function listStuckJobsOfRound(jobs: JobsOfCommit, calledStuck: readonly string[]) {
  // why: a look is up to a minute old, and a job of the round may have started since; held by "tells nothing on a look that is older than the start of a job of the round"
  if (jobs.kind !== "job_waits" || jobs.running > 0) return [];
  return jobs.waiting.filter(({ id }) => calledStuck.includes(id));
}

async function recordWhetherRoundIsStuck(
  app: Application,
  tx: WorkTransaction,
  pending: PendingEffect,
  { round, purpose, ask, commit }: SendingOfRound,
  { jobs, look }: JobsSeen,
): Promise<readonly string[]> {
  if (app.closing?.hasBegun() || (await isEffectHeldByPause(tx, pending))) throw new WaitGivenUp();
  const { stream, origin } = pending;
  const { history, state } = await logOf(tx, stream);
  if (findChecksAwaitedBy(state)?.ask !== ask) return [];
  const known = findJobsToldStuckInRound(history, round);
  const meta = systemCommandMeta(app, origin);
  const ofRound = { ask, purpose, round };
  if (known && hasStuckRoundGoneOn(known, jobs)) {
    await handleCommand(app, tx, meta, stream, { type: "RecordStuckChecksWentOn", ...ofRound });
    return [];
  }
  if (look.kind === "forge_could_not_say") return [];
  const stuck = listStuckJobsOfRound(jobs, look.stuck);
  const stuckJobs = stuck.map(({ name }) => name);
  if (stuckJobs.some((name) => !known?.stuckJobs.includes(name))) {
    const { jobsWaiting, jobsRunning } = look;
    const told = { ...ofRound, commit, stuckJobs, jobsWaiting, jobsRunning };
    await handleCommand(app, tx, meta, stream, { type: "RecordChecksToldStuck", ...told });
  }
  return stuck.map(({ id }) => id);
}

export function findStuckJobsOfRound(
  app: Application,
  pending: PendingEffect,
  sending: SendingOfRound,
): FindStuckJobs | undefined {
  const { looksAtJobs, checks, store } = app;
  if (looksAtJobs === undefined) return undefined;
  return async (jobs) => {
    const look = await looksAtJobs.tellStuckJobsNow(checks);
    return store.transaction((tx) => recordWhetherRoundIsStuck(app, tx, pending, sending, { jobs, look }));
  };
}
