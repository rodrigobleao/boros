import type { CommitId, GateOutcome, StreamEvent, StreamId } from "@boros/kernel";
import { Closing, giveUpLongWaitsOnClosing } from "../agent/closing.ts";
import type { FindStuckJobs, JobsOfCommit, RemoteChecks } from "../gates/remote-checks.ts";
import type { ProjectConfig } from "../project/project.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { historyOf } from "./requests.ts";
import { ForgeWithJobs, ONE_PLACE_IN_ORDER, partsOfShopInOrder, serveShopInOrder } from "./rounds-in-line.ts";

type DoesAtForge = "waits" | "runs" | "ended";
export type JobArriving = { readonly name: string; readonly does: DoesAtForge };
type JobAtForge = JobArriving & { readonly id: string; readonly timesRun: number };

const ENDS_AT_ONCE: readonly JobArriving[] = [{ name: "verify", does: "ended" }];
export const NEVER_STARTS: readonly JobArriving[] = [{ name: "verify", does: "waits" }];

export const FORGE_IS_AWAY = "The forge is away.";

export class ForgeWithMachines extends ForgeWithJobs {
  readonly jobsOfNextCommit = new Map<StreamId, readonly JobArriving[]>();
  readonly questionsHandedIn: boolean[] = [];
  newRunDoes: DoesAtForge = "waits";
  whyNoJobRunsAgain: string | undefined;
  isAway = false;
  beforeJobRunsAgain: (stream: StreamId | undefined) => Promise<void> = async () => {};
  private readonly jobs = new Map<CommitId, readonly JobAtForge[]>();
  private jobsNumbered = 0;
  private nextReading = Promise.withResolvers<"read">();
  private endOfBoros = Promise.withResolvers<"boros_ended">();

  letBeRead(): void {
    const { resolve } = this.nextReading;
    this.nextReading = Promise.withResolvers<"read">();
    resolve("read");
  }

  endQuestionsOfDeadBoros(): void {
    const { resolve } = this.endOfBoros;
    this.endOfBoros = Promise.withResolvers<"boros_ended">();
    resolve("boros_ended");
  }

  letJobsOf(stream: StreamId, does: DoesAtForge, name?: string): void {
    for (const [commit, listed] of this.jobs)
      if (this.streamOf.get(commit) === stream)
        this.jobs.set(
          commit,
          listed.map((job) =>
            job.does !== "ended" && (name ?? job.name) === job.name ? { ...job, does } : job,
          ),
        );
  }

  letEveryJob(does: DoesAtForge): void {
    for (const stream of new Set(this.streamOf.values())) this.letJobsOf(stream, does);
  }

  countJobsThat(does: DoesAtForge): number {
    return [...this.jobs.values()].flat().filter((job) => job.does === does).length;
  }

  private listJobsOf(commit: CommitId): readonly JobAtForge[] {
    const stream = this.streamOf.get(commit);
    const known = this.jobs.get(commit);
    if (known !== undefined || stream === undefined) return known ?? [];
    const arrived = (this.jobsOfNextCommit.get(stream) ?? ENDS_AT_ONCE).map((job) => this.listJob(job, 1));
    this.jobs.set(commit, arrived);
    this.jobsOfNextCommit.delete(stream);
    return arrived;
  }

  private listJob(job: JobArriving, timesRun: number): JobAtForge {
    this.jobsNumbered += 1;
    return { ...job, id: `job-${this.jobsNumbered}`, timesRun };
  }

  private tellJobsOf(commit: CommitId): JobsOfCommit {
    const listed = this.listJobsOf(commit);
    if (listed.length === 0) return { kind: "not_listed" };
    const running = listed.filter(({ does }) => does === "runs").length;
    const [waits, ...others] = listed
      .filter(({ does }) => does === "waits")
      .map(({ id, name }) => ({ id, name }));
    return waits === undefined
      ? { kind: "no_job_waits", running }
      : { kind: "job_waits", waiting: [waits, ...others], running };
  }

  override async readJobsOfCommit(_project: ProjectConfig, commit: CommitId): Promise<JobsOfCommit> {
    this.askedForJobs.push(commit);
    if (this.isAway) throw new Error(FORGE_IS_AWAY);
    return this.tellJobsOf(commit);
  }

  private async runStuckJobAgain(
    { checks }: ProjectConfig,
    commit: CommitId,
    called: readonly string[],
  ): Promise<void> {
    const listed = this.listJobsOf(commit);
    const stuck = listed.filter(({ id, does }) => does === "waits" && called.includes(id));
    const newRun = listed.find(({ does, timesRun }) => does !== "ended" && timesRun > 1);
    const job = newRun === undefined ? stuck[0] : stuck.find(({ id }) => id === newRun.id);
    if (job === undefined) return;
    const told = `the check ${job.name} was stuck. Times it was asked to run: ${job.timesRun}.`;
    if (job.timesRun > (checks?.reruns ?? 0)) throw new Error(told);
    const stream = this.streamOf.get(commit);
    await this.beforeJobRunsAgain(stream);
    if (this.whyNoJobRunsAgain !== undefined) throw new Error(`${told} ${this.whyNoJobRunsAgain}`);
    this.ranAgain.push(`${stream} ${job.name}`);
    const again = this.listJob({ name: job.name, does: this.newRunDoes }, job.timesRun + 1);
    this.jobs.set(
      commit,
      listed.map((each) => (each === job ? again : each)),
    );
  }

  private async judgeUntilJobsEnd(
    project: ProjectConfig,
    commit: CommitId,
    findStuckJobs: FindStuckJobs | undefined,
  ): Promise<GateOutcome> {
    for (;;) {
      const nextReading = this.nextReading.promise;
      if (!this.isAway) {
        const jobs = this.tellJobsOf(commit);
        await this.runStuckJobAgain(project, commit, (await findStuckJobs?.(jobs)) ?? []);
        if (jobs.kind === "no_job_waits" && jobs.running === 0) return { kind: "passed" };
      }
      await nextReading;
    }
  }

  override async judge(...asked: Parameters<RemoteChecks["judge"]>): Promise<GateOutcome> {
    const [project, commit, , , findStuckJobs] = asked;
    this.judged.push(commit);
    this.questionsHandedIn.push(findStuckJobs !== undefined);
    const judging = this.judgeUntilJobsEnd(project, commit, findStuckJobs);
    const ended = await Promise.race([judging, this.endOfBoros.promise]);
    if (ended === "boros_ended") throw new Error("The boros that asked ended.");
    return ended;
  }
}

export function partsOfShopWithMachines(policy = ONE_PLACE_IN_ORDER, project = PROJECT_CHECKED_ONCE_WHOLE) {
  const checks = new ForgeWithMachines();
  return { ...partsOfShopInOrder({ policy, project, checks }), checks };
}

export type PartsWithMachines = ReturnType<typeof partsOfShopWithMachines>;

export function serveShopWithMachines(parts = partsOfShopWithMachines(), given?: TestApplication) {
  const closing = new Closing();
  const open = given ?? testApplication(parts);
  const { checks } = giveUpLongWaitsOnClosing(open, closing);
  const app = given ?? { ...open, checks, closing };
  const shop = serveShopInOrder(parts, app);
  const letMinutesPass = async (minutes: number, minutesAtOnce = 1) => {
    for (let passed = 0; passed < minutes; passed += minutesAtOnce) {
      const settled = shop.letTimePass(minutesAtOnce * 60_000);
      parts.checks.letBeRead();
      await settled;
    }
  };
  return { ...shop, closing, checks: parts.checks, letMinutesPass };
}

export type ShopWithMachines = ReturnType<typeof serveShopWithMachines>;

type OfStuckChecks = Extract<StreamEvent, { type: "ChecksToldStuck" | "StuckChecksWentOn" }>;

export async function readWhatWasToldStuck(app: TestApplication, stream: StreamId): Promise<OfStuckChecks[]> {
  return (await historyOf(app, stream)).flatMap(({ body }) =>
    body.type === "ChecksToldStuck" || body.type === "StuckChecksWentOn" ? [body] : [],
  );
}
