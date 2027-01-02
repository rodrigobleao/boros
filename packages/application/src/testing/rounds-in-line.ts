import { type CommitId, type GateOutcome, PolicySchema, type StreamId } from "@boros/kernel";
import type { JobsOfCommit } from "../gates/remote-checks.ts";
import type { ProjectConfig } from "../project/project.ts";
import { workUntilTold } from "../service/front.ts";
import { handNews } from "./beside-lasting-run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "./checked-projects.ts";
import { NO_JOB_WAITS, tellOneJobWaitsBehindRunning } from "./checks.ts";
import { handClock } from "./clocks.ts";
import { ChecksAnsweredByHand, first, second, third } from "./entry-line.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { historyOf, letWorkSettle, oneStep, plan } from "./requests.ts";
import { SENDS_IN_ORDER, sendingsRecordedIn } from "./rounds-recorded.ts";
import { RecordedTroubles } from "./troubles.ts";
import { handWakeTimers } from "./wake-timers.ts";
import { FakeWorld } from "./world.ts";

export const ONE_PLACE_IN_ORDER = PolicySchema.parse({ ...SENDS_IN_ORDER, maxConcurrentStreams: 1 });

export type JobsAtForge = JobsOfCommit["kind"] | "forge_away";

function tellJobsOfKind(kind: JobsOfCommit["kind"], commit: CommitId): JobsOfCommit {
  switch (kind) {
    case "not_listed":
      return { kind };
    case "job_waits":
      return tellOneJobWaitsBehindRunning(commit);
    case "no_job_waits":
      return NO_JOB_WAITS;
  }
}

export class ForgeWithJobs extends ChecksAnsweredByHand {
  readonly jobsOf = new Map<StreamId, JobsAtForge>();
  readonly streamOf = new Map<CommitId, StreamId>();
  beforeJobsAreTold: () => Promise<void> | void = () => {};

  override async readJobsOfCommit(project: ProjectConfig, commit: CommitId): Promise<JobsOfCommit> {
    const jobs = await super.readJobsOfCommit(project, commit);
    await this.beforeJobsAreTold();
    const stream = this.streamOf.get(commit);
    const told = stream && this.jobsOf.get(stream);
    if (told === "forge_away") throw new Error("The forge did not answer.");
    return told === undefined ? jobs : tellJobsOfKind(told, commit);
  }

  streamsAskedForJobs(): (StreamId | undefined)[] {
    return this.askedForJobs.map((commit) => this.streamOf.get(commit));
  }

  streamsJudged(): (StreamId | undefined)[] {
    return this.judged.map((commit) => this.streamOf.get(commit));
  }

  answerLastRoundOf(stream: StreamId, outcome?: GateOutcome): void {
    this.answerQuestion(this.streamsJudged().lastIndexOf(stream), outcome);
  }
}

export function partsOfShopInOrder({
  policy = ONE_PLACE_IN_ORDER,
  project = PROJECT_CHECKED_ONCE_WHOLE,
  checks = new ForgeWithJobs(),
} = {}) {
  const world = new FakeWorld();
  const { offer } = world;
  world.offer = (asking, stream, commit) => {
    checks.streamOf.set(commit, stream);
    return offer(asking, stream, commit);
  };
  const [store, clock, troubles] = [new MemoryStore(), handClock(), new RecordedTroubles()];
  return { policy, project, checks, world, store, clock, troubles };
}

export type PartsOfShop = ReturnType<typeof partsOfShopInOrder>;

const TIMES_WORK_OF_SEVERAL_STREAMS_SETTLES = 5;

export async function letWorkOfSeveralStreamsSettle(): Promise<void> {
  for (let time = 0; time < TIMES_WORK_OF_SEVERAL_STREAMS_SETTLES; time++) await letWorkSettle();
}

export const streamsOffered = ({ log }: FakeWorld): string[] =>
  log.filter((line) => line.startsWith("offer ")).map((line) => line.replace("offer ", ""));

export async function countRoundsSentBy(app: TestApplication, stream: StreamId): Promise<number> {
  return sendingsRecordedIn(await historyOf(app, stream)).length;
}

export function serveShopInOrder(parts: PartsOfShop, app = testApplication(parts)) {
  const { world, clock } = parts;
  const [news, timers] = [handNews(), handWakeTimers(clock)];
  const { startWakeTimer } = timers;
  let isOpen = true;
  const working = workUntilTold(app, {
    before: () => {},
    asked: news.asked,
    startWakeTimer,
    wait: async (ms) => {
      const wake = ms === undefined ? [] : [startWakeTimer(ms).ended];
      if (isOpen) await Promise.race([news.asked(), ...wake]);
      return isOpen;
    },
  });
  const lookAgain = async () => {
    news.raise();
    await letWorkOfSeveralStreamsSettle();
  };
  return {
    ...parts,
    app,
    working,
    lookAgain,
    sent: () => streamsOffered(world),
    ask: async (...streams: StreamId[]) => {
      for (const stream of streams) await plan(app, stream, oneStep);
      await lookAgain();
    },
    letTimePass: async (ms: number) => {
      timers.letTimePass(ms);
      await letWorkOfSeveralStreamsSettle();
    },
    close: async () => {
      isOpen = false;
      news.raise();
      await working;
    },
  };
}

export type ServedShop = ReturnType<typeof serveShopInOrder>;

export const ABOUT_JOBS = "what waits for a machine at the forge of the project shop";

export async function openWithFirstAtForge(parts = partsOfShopInOrder(), app = testApplication(parts)) {
  const shop = serveShopInOrder(parts, app);
  shop.checks.jobsOf.set(first, "job_waits");
  await shop.ask(first, second, third);
  const sent = shop.sent().join(", ");
  if (sent !== first) throw new Error(`Only the first round was to be at the forge, and there are: ${sent}.`);
  return shop;
}
