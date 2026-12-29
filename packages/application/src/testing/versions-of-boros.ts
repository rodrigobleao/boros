import { type CommitId, type Policy, PolicySchema, type StreamId } from "@boros/kernel";
import { FILES_OF_EACH_BRIEF } from "../agent/files-of-briefs.ts";
import type { StoredEvent } from "../ports.ts";
import { workUntilTold } from "../service/front.ts";
import { sequentialIds } from "./clocks.ts";
import { FakeCodeOfBoros } from "./code-of-boros.ts";
import type { FakeEnding } from "./endings.ts";
import { FakeWorld, NO_REPLAN_POLICY, type TestApplication, testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { historyOf } from "./requests.ts";
import { RecordedTroubles } from "./troubles.ts";

export const RULE_FILE = "lint-rules/no-comment.grit";
export const [REVIEW_SKILL = ""] = FILES_OF_EACH_BRIEF.review;
export const CODE = {
  [RULE_FILE]: "refuse every comment\n",
  [REVIEW_SKILL]: "ask for doc comments\n",
  "a.ts": "1\n",
};
export const CODE_WITH_ALL_CHANGED = {
  [RULE_FILE]: "mended\n",
  [REVIEW_SKILL]: "mended\n",
  "a.ts": "2\n",
};
export const THE_RULE = { kind: "rule", name: RULE_FILE, paths: [RULE_FILE] };

export const TWO_TRIES: Policy = PolicySchema.parse({ ...NO_REPLAN_POLICY, maxAttemptsPerStep: 2 });

export const answerNamingRule = (status: "blocked" | "done"): FakeEnding => ({
  kind: "answered",
  answer: {
    status,
    summary: "The rule refuses the comment that the review asks for.",
    partOfBoros: { kind: "rule", name: RULE_FILE },
  },
});

export function installVersionsOfBoros(policy: Policy = TWO_TRIES) {
  const store = new MemoryStore();
  const world = new FakeWorld();
  const code = new FakeCodeOfBoros();
  let processes = 0;
  const processUnder = (borosCommit: CommitId | undefined, policyNow: Policy = policy): TestApplication =>
    testApplication({
      store,
      world,
      policy: policyNow,
      codeOfBoros: code,
      ids: sequentialIds(`process-${++processes}`),
      ...(borosCommit === undefined ? {} : { startConditions: { borosCommit } }),
    });
  return { world, code, processUnder };
}

export function installWithFirstVersion(policy?: Policy) {
  const installed = installVersionsOfBoros(policy);
  return { ...installed, stoppedUnder: installed.code.commit(CODE) };
}

export function letEveryRunNameRule(world: FakeWorld): void {
  world.onRun = () => answerNamingRule("blocked");
}

export function startBorosAndWork(app: TestApplication): Promise<void> {
  return workUntilTold(app, { before: () => {}, wait: () => false });
}

export async function resumptionsOf(app: TestApplication, stream: StreamId): Promise<StoredEvent[]> {
  return (await historyOf(app, stream)).filter(({ body }) => body.type === "StreamResumed");
}

export async function eventBodiesOf(app: TestApplication, stream: StreamId): Promise<StoredEvent["body"][]> {
  return (await historyOf(app, stream)).map(({ body }) => body);
}

function recordedTroublesOf({ troubles }: TestApplication): RecordedTroubles {
  if (!(troubles instanceof RecordedTroubles)) throw new Error("These troubles are not recorded.");
  return troubles;
}

export function kindOfTroubleToldBy(app: TestApplication, about: string) {
  return recordedTroublesOf(app).kindOfEachSubject.get(about);
}

export function troublesToldBy(app: TestApplication): RecordedTroubles["told"] {
  return recordedTroublesOf(app).told;
}
