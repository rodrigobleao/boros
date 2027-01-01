import type { GateOutcome } from "@boros/kernel";
import { type BothRoundsBench, LAST_GATE_REFUSES, REMOTE_REFUSES_FOR_GOOD } from "./both-rounds-by-hand.ts";
import { PROJECT_WITH_ENTRY_GATE } from "./entry-gates.ts";
import type { TestApplication } from "./fakes.ts";
import { historyOf, stream } from "./requests.ts";
import { readStopsOf } from "./stopped-queues.ts";
import type { RecordedTroubles } from "./troubles.ts";

export const REFUSALS = { remote: REMOTE_REFUSES_FOR_GOOD, lastGates: LAST_GATE_REFUSES } as const;
export const WORDS_TOLD = {
  remote: { kind: "broken_after_rebase", gate: "static", detail: "expected 2, got 3" },
  lastGates: { kind: "change_refused", gate: "sandbox", detail: "nothing held it" },
} as const;

export const REMOTE_COULD_NOT_RUN: GateOutcome = {
  kind: "could_not_run",
  gate: "static",
  detail: "The forge has no machine.",
};
export const LAST_GATE_COULD_NOT_RUN: GateOutcome = {
  kind: "could_not_run",
  gate: "sandbox",
  detail: "The machine has no sandbox.",
};

export const listPending = ({ store }: TestApplication) => store.transaction((tx) => tx.pendingEffects());

export async function listKindsPending(app: TestApplication): Promise<string[]> {
  return (await listPending(app)).map(({ effect }) => effect.kind);
}

export async function findUnheldRound(app: TestApplication) {
  const round = (await listPending(app)).find(({ effect }) => effect.kind === "RunGates");
  if (round === undefined) throw new Error("No unheld gates are awaited.");
  return { kind: "gates", ref: { stream, id: round.id } };
}

export async function readWhatWorkLeaves(app: TestApplication, troubles: RecordedTroubles) {
  return {
    events: await historyOf(app, stream),
    pending: await listPending(app),
    stops: await readStopsOf(app, PROJECT_WITH_ENTRY_GATE),
    checksOnTrunk: await app.store.transaction((tx) =>
      tx.checksOnTrunkOf({
        organization: PROJECT_WITH_ENTRY_GATE.organization,
        project: PROJECT_WITH_ENTRY_GATE.id,
      }),
    ),
    troubles: [...troubles.told],
  };
}

export async function giveUpAfterThreeFailures(work: BothRoundsBench, side: "remote" | "lastGates") {
  for (const time of [1, 2, 3]) {
    await work[side].untilAsked(time);
    work[side].fail(time);
  }
}

export function makeDeafToStops({ world }: TestApplication): string[] {
  const told: string[] = [];
  world.stop = async ({ ref }) => {
    told.push(ref.id);
  };
  return told;
}
