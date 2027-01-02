import { type CommitId, type Policy, StreamIdSchema } from "@boros/kernel";
import type { RunRequest } from "../agent/run-contract.ts";
import { answerInterview, type InterviewOutcome } from "../interviews/interview.ts";
import type { WorkStore } from "../ports.ts";
import type { InterviewRead } from "../requests/interview-home.ts";
import type { InterviewToAnswer } from "../rounds/interview-earlier.ts";
import { type HandClock, handClock } from "./clocks.ts";
import { FakeDisk } from "./disk.ts";
import { type TestApplication, testApplication } from "./fakes.ts";
import {
  type GivenInterviewAnswer,
  givenInterviewAnswer,
  givenInterviewPoint,
  givenInterviewUnit,
} from "./interviews.ts";
import { interviewIn, interviewNamed } from "./kept-interviews.ts";
import { TEST_POLICY, TEST_PROJECT } from "./projects.ts";
import { RecordedTroubles } from "./troubles.ts";

export const START_OF_INTERVIEWS = 1_000_000;

export const COMMAND = "Paint the zeppelin with marmalade before the walrus wakes";

export const INTERVIEW = interviewNamed("orders");

export const SOURCE_FILE = "src/export.ts";
export const SOURCE_TEXT = '// orders\nconst SEPARATOR = ",";\n';

export const coveredAnswer = (changed: Partial<GivenInterviewAnswer> = {}): GivenInterviewAnswer =>
  givenInterviewAnswer({ units: [givenInterviewUnit({ holds: ["b1", "d1"] })], ...changed });

export const uncoveredAnswer = (): GivenInterviewAnswer =>
  givenInterviewAnswer({ decided: [givenInterviewPoint()] });

export const WHY_UNCOVERED =
  "The interview ended without the answer that was asked. What was wrong: decided.0 (the point d1 is held by no unit).";

type FileRead = { readonly path: string; readonly commit: CommitId | undefined };

export type InterviewToAsk = {
  readonly app: TestApplication;
  readonly clock: HandClock;
  readonly disk: FakeDisk;
  readonly troubles: RecordedTroubles;
  readonly ask: (command?: string) => Promise<InterviewOutcome>;
  readonly askTo: (toAnswer: InterviewToAnswer) => Promise<InterviewOutcome>;
  readonly answerInTurn: (...answers: readonly unknown[]) => void;
  readonly asked: () => readonly RunRequest[];
  readonly kept: () => Promise<InterviewRead>;
  readonly trunkReads: () => number;
  readonly filesRead: readonly FileRead[];
};

export function interviewToAsk({
  policy = TEST_POLICY,
  project = TEST_PROJECT,
  store,
}: {
  policy?: Policy;
  project?: typeof TEST_PROJECT;
  store?: WorkStore;
} = {}): InterviewToAsk {
  const [clock, disk, troubles] = [handClock(START_OF_INTERVIEWS), new FakeDisk(), new RecordedTroubles()];
  const parts = { policy, project, clock, disk, troubles };
  const app = testApplication(store === undefined ? parts : { ...parts, store });
  const { world } = app;
  world.memory.repository.land("AGENTS.md", "Every price is in cents.\n");
  world.memory.repository.land(SOURCE_FILE, SOURCE_TEXT);
  world.onInterview = () => coveredAnswer();
  const filesRead: FileRead[] = [];
  const { trunkFile, trunkHead } = world;
  let trunkReads = 0;
  world.trunkFile = (shop, path, commit) => {
    filesRead.push({ path, commit });
    return trunkFile(shop, path, commit);
  };
  world.trunkHead = () => {
    trunkReads += 1;
    return trunkHead();
  };
  const askTo = (toAnswer: InterviewToAnswer) => answerInterview(app, project, toAnswer);
  return {
    app,
    clock,
    disk,
    troubles,
    ask: (command = COMMAND) => askTo({ kind: "command", interview: INTERVIEW, command }),
    askTo,
    answerInTurn: (...answers) => {
      world.onInterview = ({ attempt }) => answers[attempt - 1];
    },
    asked: () => world.requests,
    kept: () => interviewIn(app.store, INTERVIEW),
    trunkReads: () => trunkReads,
    filesRead,
  };
}

export const whatIsOpenIn = ({ store }: Pick<TestApplication, "store">) =>
  store.transaction(async (tx) => ({
    streams: await tx.streams(),
    open: await tx.openStreams(),
    effects: await tx.pendingEffects(),
  }));

export const NOTHING_OPEN = { streams: [], open: [], effects: [] };

export const STREAM_OF_INTERVIEWS = StreamIdSchema.parse(TEST_PROJECT.id);
