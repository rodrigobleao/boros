import { type CommitId, type GateOutcome, type StreamId, StreamIdSchema } from "@boros/kernel";
import { leaveOutEventsBesideWork } from "../log/events-left-out.ts";
import type { ProjectConfig } from "../project/project.ts";
import { runUntilIdle } from "../service/run.ts";
import { handNews } from "./beside-lasting-run.ts";
import { ChecksWithTrunkReadApart } from "./checked-projects.ts";
import { DONE, type FakeEnding } from "./endings.ts";
import type { TestApplication } from "./fakes.ts";
import { historyOf, letWorkSettle, oneStep, plan, until } from "./requests.ts";

export const first = StreamIdSchema.parse("stream-1");
export const second = StreamIdSchema.parse("stream-2");
export const third = StreamIdSchema.parse("stream-3");
export const further = StreamIdSchema.parse("stream-further");

export const REFUSED_FOR_CERTAIN: GateOutcome = {
  kind: "failed",
  gate: "mutation",
  detail: "3 wrong changes went unnoticed",
};

export class ChecksAnsweredByHand extends ChecksWithTrunkReadApart {
  private readonly answers: ((outcome: GateOutcome) => void)[] = [];
  private answersAtOnce = false;

  override judge(_project: ProjectConfig, commit: CommitId): Promise<GateOutcome> {
    const { promise, resolve } = Promise.withResolvers<GateOutcome>();
    this.judged.push(commit);
    this.answers.push(resolve);
    if (this.answersAtOnce) resolve({ kind: "passed" });
    return promise;
  }

  answerQuestion(question: number, outcome: GateOutcome = { kind: "passed" }): void {
    const answer = this.answers[question];
    if (answer === undefined) throw new Error(`The forge was not asked the question ${question}.`);
    answer(outcome);
  }

  passAllFromNowOn(): void {
    this.answersAtOnce = true;
    for (const answer of this.answers) answer({ kind: "passed" });
  }

  untilAsked(questions: number): Promise<void> {
    return until(() => this.judged.length === questions);
  }
}

export type WorkWithRunsHeld = {
  readonly working: Promise<unknown>;
  readonly endRunOf: (stream: StreamId) => Promise<void>;
  readonly lookAgain: () => Promise<void>;
};

export function workWithRunsHeld(app: TestApplication): WorkWithRunsHeld {
  const endings = new Map<StreamId, () => void>();
  app.world.onRun = ({ workspace }) =>
    new Promise<FakeEnding>((resolve) => endings.set(workspace.stream, () => resolve(DONE)));
  const news = handNews();
  const working = runUntilIdle(app, news.asked);
  return {
    working,
    endRunOf: async (stream) => {
      await until(() => endings.has(stream));
      endings.get(stream)?.();
      endings.delete(stream);
    },
    lookAgain: async () => {
      news.raise();
      await letWorkSettle();
    },
  };
}

export async function workUntilForgeAskedAboutEach(
  app: TestApplication,
  checks: ChecksAnsweredByHand,
  created: readonly StreamId[],
  asked: readonly StreamId[] = created,
): Promise<WorkWithRunsHeld> {
  for (const stream of created) await plan(app, stream, oneStep);
  const work = workWithRunsHeld(app);
  for (const [index, stream] of asked.entries()) {
    await work.endRunOf(stream);
    await checks.untilAsked(index + 1);
  }
  return work;
}

export async function kindsInLogOf(app: TestApplication, stream: StreamId): Promise<string[]> {
  return (await historyOf(app, stream)).map(({ body }) => body.type);
}

export async function kindsOfWorkInLogOf(app: TestApplication, stream: StreamId): Promise<string[]> {
  return leaveOutEventsBesideWork(await historyOf(app, stream)).map(({ body }) => body.type);
}

export function entriesInOrder({ world }: TestApplication): string[] {
  return world.log.filter((line) => line.startsWith("merge")).map((line) => line.replace("merge ", ""));
}
