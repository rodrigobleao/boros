import type { Policy } from "@boros/kernel";
import type { RunRequest } from "../agent/run-contract.ts";
import { type ReadingOfIssues, readOpenIssues } from "../issues/issues-reading.ts";
import type { IdSource } from "../ports.ts";
import { type ProjectConfig, ProjectConfigSchema } from "../project/project.ts";
import type { Look } from "../reports/look.ts";
import { type AnswerOfIssue, listNewestAnswersOfIssues } from "../reports/newest-answers-of-issues.ts";
import { type HandClock, handClock, sequentialIds } from "./clocks.ts";
import { looksRecordedIn } from "./daily-readings.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "./fakes.ts";
import { FakeOpenIssues } from "./open-issues.ts";

export const START_OF_READINGS = Date.parse("2026-12-28T09:00:00.000Z");
export const BOOKS_FILE = "src/books.ts";
export const TEST_OF_BOOKS = "src/books.test.ts";
export const LINE_OF_TEST = 'it("sells a book at its price", () => {});';

export function projectWhoseIssuesAreRead(read: object | null = {}): ProjectConfig {
  return ProjectConfigSchema.parse({
    ...TEST_PROJECT,
    remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-over"] },
    issues: { repository: "acme/shop", label: "boros", authors: ["ana"], ...(read === null ? {} : { read }) },
  });
}

export const proofInTest = (told: object = {}) => ({ file: TEST_OF_BOOKS, quote: LINE_OF_TEST, ...told });

export const pointShown = (point = "Books are sold.", proof: object = proofInTest()) => ({ point, proof });

export const workLeft = (told: object = {}) => ({
  work: "defect",
  trouble: { kind: "seen", streams: [{ stream: "books", event: 2 }], where: "Two parks of the last month." },
  files: [{ path: BOOKS_FILE, isNew: false }],
  size: "small",
  ...told,
});

export const tooLarge = (told: object = {}) => ({
  kind: "too_large",
  parts: ["Books", "Maps"].map((title) => ({ title, trueWhenDone: `${title} are sold.` })),
  left: workLeft({ files: [] }),
  ...told,
});

export const worthDoing = (told: object = {}) => ({
  kind: "worth_doing",
  ...workLeft(),
  worth: "Books are sold at a wrong price.",
  comesAfter: [],
  request: "Sell each book at its price.",
  ...told,
});

export type IssuesUnderReading = {
  readonly app: TestApplication;
  readonly clock: HandClock;
  readonly project: ProjectConfig;
  readonly openIssues: FakeOpenIssues;
  readonly read: () => Promise<ReadingOfIssues>;
  readonly answerWith: (answers: Readonly<Record<number, unknown>>) => void;
  readonly asked: () => RunRequest[];
  readonly numbersAsked: () => number[][];
  readonly looks: () => Promise<Look[]>;
  readonly answerOf: (issue: number) => Promise<AnswerOfIssue | undefined>;
};

export function issuesUnderReading({
  read,
  policy = TEST_POLICY,
  issues = 0,
  ids = sequentialIds(),
}: {
  read?: object;
  policy?: Policy;
  issues?: number;
  ids?: IdSource;
} = {}): IssuesUnderReading {
  const project = projectWhoseIssuesAreRead(read);
  const clock = handClock(START_OF_READINGS);
  const openIssues = new FakeOpenIssues();
  const app = testApplication({ project, clock, policy, openIssues, ids });
  const { repository } = app.world.memory;
  repository.land(BOOKS_FILE, "export const price = 12;\n");
  repository.land(TEST_OF_BOOKS, `${LINE_OF_TEST}\n`);
  for (let each = 0; each < issues; each += 1) openIssues.open(project);
  const answerWith = (answers: Readonly<Record<number, unknown>>) => {
    app.world.onPropose = () => ({
      issues: Object.entries(answers).map(([number, answer]) => ({ number: Number(number), answer })),
    });
  };
  answerWith({});
  const looks = () => looksRecordedIn(app);
  const asked = () => app.world.requests;
  return {
    app,
    clock,
    project,
    openIssues,
    read: () => readOpenIssues(app, project),
    answerWith,
    asked,
    numbersAsked: () => asked().map(({ brief }) => numbersToldIn(brief.opening)),
    looks,
    answerOf: async (issue) => listNewestAnswersOfIssues(await looks()).get(issue),
  };
}

export const isSecondQuestion = ({ run }: Pick<RunRequest, "run">): boolean => run.id.endsWith("-again");

export function answerTwice(
  { app }: IssuesUnderReading,
  first: Readonly<Record<number, unknown>>,
  second: (request: RunRequest) => unknown,
): void {
  const issues = Object.entries(first).map(([number, answer]) => ({ number: Number(number), answer }));
  app.world.onPropose = (request) => (isSecondQuestion(request) ? second(request) : { issues });
}

export async function readUntilNoneIsDue({ read, clock, asked }: IssuesUnderReading): Promise<number> {
  const before = asked().length;
  for (let runs = -1; runs !== asked().length; ) {
    runs = asked().length;
    await read();
    clock.advance(1);
  }
  return asked().length - before;
}

export function issuesToldIn(opening: string): string[] {
  return opening.split("\n").filter((line) => line.startsWith('{"number":'));
}

function numbersToldIn(opening: string): number[] {
  return issuesToldIn(opening).map((line) => Number(line.match(/\d+/)?.[0]));
}
