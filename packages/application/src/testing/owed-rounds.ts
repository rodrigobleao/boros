import { EventIdSchema, type GateOutcome, type Policy, PolicySchema, SequenceSchema } from "@boros/kernel";
import type { Awaitable, StoredEvent, WorkTransaction } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import { benchWithEntryGate, type EntryBench, READ_BY_A_REVIEWER } from "./entry-gates.ts";
import type { TestApplication, testApplication } from "./fakes.ts";
import { MemoryStore } from "./memory-store.ts";
import { historyOf, oneStep, plan, stream } from "./requests.ts";

export const SHORT_MENDS_LET_IN: Policy = PolicySchema.parse({
  ...READ_BY_A_REVIEWER,
  maxAttemptsPerStep: 5,
  gates: { rerunsOnFailure: 0, shortMendLines: 3 },
});

export const REFUSED_OVER_ONE_LINE: Extract<GateOutcome, { kind: "failed" }> = {
  kind: "failed",
  gate: "mutation",
  detail: "1 went unnoticed.",
  unnoticedChanges: {
    kind: "lines",
    lines: [{ path: "src/other.ts", line: 1, wrong: "`round();` left out" }],
  },
};

function isMendOpenIn(history: readonly StoredEvent[]): boolean {
  const last = history.findLast(({ body }) => body.type === "ShortMendOpened" || body.type === "MendWent");
  return last?.body.type === "ShortMendOpened";
}

function sayMendWentShort(events: readonly StoredEvent[]): StoredEvent[] {
  const [first] = events;
  if (first === undefined) return [];
  const mend: StoredEvent = {
    meta: { ...first.meta, id: EventIdSchema.parse(`${first.meta.id}-mend`) },
    body: { type: "MendWent", way: { kind: "short" } },
  };
  const moved = events.map(({ meta, body }) => ({
    meta: { ...meta, sequence: SequenceSchema.parse(meta.sequence + 1) },
    body,
  }));
  return [mend, ...moved];
}

export class StoreWhereMendsGoShort extends MemoryStore {
  override transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return super.transaction((tx) =>
      work({
        ...tx,
        append: async (events) => {
          const passed = events.find(({ body }) => body.type === "GatesPassed" && body.purpose === "step");
          const isSaid = passed !== undefined && isMendOpenIn(await tx.eventsOf(passed.meta.stream));
          await tx.append(isSaid ? sayMendWentShort(events) : events);
        },
      }),
    );
  }
}

export function answerQuestionsInOrder(
  { app, checks }: Pick<EntryBench, "app" | "checks">,
  answers: readonly GateOutcome[],
): void {
  checks.onChecks = () => {
    app.world.log.push("remote");
    return answers[checks.judged.length - 1] ?? { kind: "passed" };
  };
}

export function benchWithShortMend(
  laterAnswers: readonly GateOutcome[] = [],
  more: Parameters<typeof testApplication>[0] = {},
): EntryBench {
  const bench = benchWithEntryGate([], {
    policy: SHORT_MENDS_LET_IN,
    store: new StoreWhereMendsGoShort(),
    ...more,
  });
  answerQuestionsInOrder(bench, [REFUSED_OVER_ONE_LINE, ...laterAnswers]);
  return bench;
}

export async function workOnStream(app: TestApplication): Promise<void> {
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
}

export async function bodiesOfStream(app: TestApplication) {
  return (await historyOf(app, stream)).map(({ body }) => body);
}
