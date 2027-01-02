import type { CommitId, StreamId } from "@boros/kernel";
import type { JobsOfCommit } from "../gates/remote-checks.ts";
import type { Cursor } from "../log/cursor.ts";
import type { Application, WorkStore } from "../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import { JOBS_LOOK_INTERVAL_MS, LooksAtJobsAsked } from "../sending/look-at-jobs-asked.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { FakeChecks } from "./checks.ts";
import { type HandClock, handClock } from "./clocks.ts";
import { first, third } from "./entry-line.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { directoryOf } from "./projects.ts";
import { askThirdFirstAndSecond, commitSent, giveCommand, recordRoundSent } from "./rounds-asked.ts";
import { RecordedTroubles } from "./troubles.ts";

export const OF_THIRD = commitSent("a");
export const OF_FIRST = commitSent("b");
export const OF_TRUNK = commitSent("d");

export const ABOUT_JOBS_ASKED = "the jobs that boros asked of the forge";

export const NOT_LISTED: JobsOfCommit = { kind: "not_listed" };

export const BLOG_WITH_CHECKS = ProjectConfigSchema.parse({ ...PROJECT_CHECKED_ONCE_WHOLE, id: "blog" });

export function jobsRun(running: number): JobsOfCommit {
  return { kind: "no_job_waits", running };
}

export function jobsWait(id: string, ...others: readonly string[]): JobsOfCommit {
  const nameJob = (job: string) => ({ id: job, name: `name of ${job}` });
  return { kind: "job_waits", waiting: [nameJob(id), ...others.map(nameJob)], running: 0 };
}

class StoreTellingWhatIsRead implements WorkStore {
  readonly logsReadAfter: { readonly project: string; readonly after: Cursor; readonly limit: number }[] = [];
  readonly streamsRead: StreamId[] = [];
  beforeTransaction: () => void = () => {};
  private readonly store: WorkStore;

  constructor(store: WorkStore) {
    this.store = store;
  }

  transaction: WorkStore["transaction"] = async (work) => {
    this.beforeTransaction();
    return this.store.transaction((tx) =>
      work({
        ...tx,
        eventsAfter: (origin, after, limit) => {
          this.logsReadAfter.push({ project: origin.project, after, limit });
          return tx.eventsAfter(origin, after, limit);
        },
        eventsOf: (stream) => {
          this.streamsRead.push(stream);
          return tx.eventsOf(stream);
        },
      }),
    );
  };

  close: WorkStore["close"] = () => this.store.close();
}

export function startLooking(
  app: TestApplication,
  clock: HandClock,
  projects: readonly ProjectConfig[] = [PROJECT_CHECKED_ONCE_WHOLE],
) {
  const checks = new FakeChecks();
  const jobs = new Map<CommitId, JobsOfCommit>();
  checks.onJobs = (commit) => jobs.get(commit) ?? NOT_LISTED;
  const troubles = new RecordedTroubles();
  const store = new StoreTellingWhatIsRead(app.store);
  const parts: Application = { ...app, store, clock, checks, troubles, projects: directoryOf(...projects) };
  const startAnew = () => new LooksAtJobsAsked(parts);
  const looks = startAnew();
  const look = () => looks.tellStuckJobsNow(checks);
  const lookLater = (afterMs = JOBS_LOOK_INTERVAL_MS) => {
    clock.advance(afterMs);
    return look();
  };
  const takeAskedForJobs = () => checks.askedForJobs.splice(0);
  return {
    app,
    clock,
    parts,
    checks,
    jobs,
    troubles,
    store,
    looks,
    startAnew,
    look,
    lookLater,
    takeAskedForJobs,
  };
}

export type Looking = ReturnType<typeof startLooking>;

export async function lookWithThirdAndFirstSent(projects?: readonly ProjectConfig[]): Promise<Looking> {
  const { app, clock } = await askThirdFirstAndSecond();
  await recordRoundSent(app, third, OF_THIRD);
  await recordRoundSent(app, first, OF_FIRST);
  return startLooking(app, clock, projects);
}

export function lookWithNoRoundSent(): Looking {
  return startLooking(testApplication({ project: PROJECT_CHECKED_ONCE_WHOLE }), handClock());
}

export async function cancelThird({ app }: Looking): Promise<void> {
  const { kind } = await giveCommand(app, third, { type: "CancelStream" });
  if (kind !== "accepted") throw new Error(`That the stream ${third} is cancelled was ${kind}.`);
}
