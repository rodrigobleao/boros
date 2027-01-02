import {
  type IdleLooksOfWaitingJobs,
  type Instant,
  type LookAtJobsAsked,
  MS_PER_MINUTE,
  tellStuckJobsAfterLook,
} from "@boros/kernel";
import { WaitGivenUp } from "../agent/closing.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import type { Application } from "../ports.ts";
import {
  type CommitAtForge,
  CommitsSentInLogs,
  isProjectWithChecks,
  listCommitsOfAwaitedRounds,
  nameCommitAtForge,
  type ProjectWithChecks,
} from "./commits-at-forge.ts";

// why: a machine takes about a minute to start a job when nothing runs, and each look costs a call for each commit; held by "is taken one minute after the last one ended, and not a moment before"
export const JOBS_LOOK_INTERVAL_MS = MS_PER_MINUTE;

const ABOUT_JOBS_ASKED = "the jobs that boros asked of the forge";

export type StuckJobsTold =
  | {
      readonly kind: "seen";
      readonly stuck: readonly string[];
      readonly jobsWaiting: number;
      readonly jobsRunning: number;
    }
  | { readonly kind: "forge_could_not_say" };

type CommitToAsk =
  | (CommitAtForge & { readonly kind: "awaited" })
  | (CommitAtForge & { readonly kind: "sent_before"; readonly project: ProjectWithChecks });

type LastLook = { readonly told: StuckJobsTold; readonly endedAt: Instant };

type RemoteChecks = Application["checks"];

type JobsReader = Pick<RemoteChecks, "readJobsOfCommit">;

export type JobsOfCommit = Awaited<ReturnType<JobsReader["readJobsOfCommit"]>>;

type FailedQuestion = { readonly kind: "forge_could_not_say"; readonly failure: unknown };

async function readJobsOrFailure(
  checks: JobsReader,
  { project, commit }: CommitAtForge,
): Promise<JobsOfCommit | FailedQuestion> {
  try {
    return await checks.readJobsOfCommit(project, commit);
  } catch (failure) {
    if (failure instanceof WaitGivenUp) throw failure;
    return { kind: "forge_could_not_say", failure };
  }
}

function listJobsWaitingInLine({ kind }: CommitToAsk, jobs: JobsOfCommit): readonly string[] {
  return kind === "awaited" && jobs.kind === "job_waits" ? jobs.waiting.map(({ id }) => id) : [];
}

export class LooksAtJobsAsked {
  private readonly app: Pick<Application, "store" | "clock" | "ids" | "projects" | "troubles">;
  private readonly commitsJudged = new Set<CommitAtForge>();
  private readonly commitsSent = new CommitsSentInLogs();
  private idleLooks: IdleLooksOfWaitingJobs = new Map();
  private lastLook: LastLook | undefined;
  private lookUnderWay: Promise<StuckJobsTold> | undefined;

  constructor(app: Pick<Application, "store" | "clock" | "ids" | "projects" | "troubles">) {
    this.app = app;
  }

  watchCommitsJudged(checks: RemoteChecks): RemoteChecks {
    const keepWhileJudged = async <Answer>(
      judged: CommitAtForge,
      judge: () => Promise<Answer>,
    ): Promise<Answer> => {
      this.commitsJudged.add(judged);
      try {
        return await judge();
      } finally {
        this.commitsJudged.delete(judged);
      }
    };
    return {
      judge: (project, commit, ...others) =>
        keepWhileJudged({ project, commit }, () => checks.judge(project, commit, ...others)),
      judgeTrunk: (project, commit, ...others) =>
        keepWhileJudged({ project, commit }, () => checks.judgeTrunk(project, commit, ...others)),
      readJobsOfCommit: (project, commit) => checks.readJobsOfCommit(project, commit),
    };
  }

  async tellStuckJobsNow(checks: JobsReader): Promise<StuckJobsTold> {
    const lastLook = this.findLastLookStillGood();
    if (lastLook) return lastLook.told;
    if (this.lookUnderWay === undefined) return this.startLook(checks);
    try {
      return await this.lookUnderWay;
    } catch (failure) {
      // why: the one who began the look may be paused while whoever joined it is not; held by "is taken anew for whoever joined one that another gave up"
      if (failure instanceof WaitGivenUp) return this.tellStuckJobsNow(checks);
      throw failure;
    }
  }

  private findLastLookStillGood(): LastLook | undefined {
    if (this.lastLook === undefined) return undefined;
    const sinceLastLookMs = this.app.clock.now() - this.lastLook.endedAt;
    // why: a clock set back would keep the last answer until it came back to that instant; held by "is taken anew when the clock was set back since the last one"
    const isStillGood = sinceLastLookMs >= 0 && sinceLastLookMs < JOBS_LOOK_INTERVAL_MS;
    return isStillGood ? this.lastLook : undefined;
  }

  private startLook(checks: JobsReader): Promise<StuckJobsTold> {
    const look = this.takeLook(checks).finally(() => {
      this.lookUnderWay = undefined;
    });
    this.lookUnderWay = look;
    return look;
  }

  private async takeLook(checks: JobsReader): Promise<StuckJobsTold> {
    const look = await this.askUntilJobRuns(checks);
    const { known, stuck } = tellStuckJobsAfterLook(this.idleLooks, look);
    this.idleLooks = known;
    const told: StuckJobsTold =
      look.kind === "seen"
        ? { kind: "seen", stuck, jobsWaiting: look.waiting.length, jobsRunning: look.running }
        : { kind: "forge_could_not_say" };
    this.lastLook = { told, endedAt: this.app.clock.now() };
    return told;
  }

  private async askUntilJobRuns(checks: JobsReader): Promise<LookAtJobsAsked> {
    const waiting: string[] = [];
    let running = 0;
    let wasForgeAsked = false;
    for await (const asked of this.listCommitsToAsk()) {
      const jobs = await readJobsOrFailure(checks, asked);
      if (jobs.kind === "forge_could_not_say") {
        this.tellFailedQuestion(asked, jobs);
        return jobs;
      }
      wasForgeAsked = true;
      waiting.push(...listJobsWaitingInLine(asked, jobs));
      running = jobs.kind === "not_listed" ? 0 : jobs.running;
      if (running > 0) break;
      if (jobs.kind === "no_job_waits" && asked.kind === "sent_before")
        this.commitsSent.forgetCommitThatEnded(asked.project, asked.commit);
    }
    // why: a look that asked nothing knows nothing of the forge, and would end a trouble that still stands; held by "tells nothing of the forge when there was no commit to ask about"
    if (wasForgeAsked) this.app.troubles.tell(subjectThatEnded(ABOUT_JOBS_ASKED), []);
    return { kind: "seen", waiting: [...new Set(waiting)], running };
  }

  private async *listCommitsToAsk(): AsyncGenerator<CommitToAsk> {
    const projects = this.app.projects.all().filter(isProjectWithChecks);
    const ofRounds = await this.app.store.transaction((tx) =>
      listCommitsOfAwaitedRounds(this.app, tx, projects),
    );
    const awaited = new Map(
      [...ofRounds, ...this.commitsJudged].map((asked) => [nameCommitAtForge(asked), asked]),
    );
    for (const asked of awaited.values()) yield { ...asked, kind: "awaited" };
    for (const project of projects) {
      for (const commit of await this.commitsSent.listCommitsStillInTime(this.app, project))
        if (!awaited.has(nameCommitAtForge({ project, commit })))
          yield { kind: "sent_before", project, commit };
    }
  }

  private tellFailedQuestion({ project, commit }: CommitAtForge, { failure }: FailedQuestion): void {
    this.app.troubles.tell(subjectThatEnded(ABOUT_JOBS_ASKED), [
      `${ABOUT_JOBS_ASKED} could not be read, those of the commit ${commit} of the project ${project.id}, and none is told stuck: ${saidBy(failure)}`,
    ]);
  }
}

export function shareLooksAmongAllRounds(app: Application): Application {
  if (!app.policy.gates.sendChecksInOrder) return app;
  const looksAtJobs = new LooksAtJobsAsked(app);
  return { ...app, looksAtJobs, checks: looksAtJobs.watchCommitsJudged(app.checks) };
}
