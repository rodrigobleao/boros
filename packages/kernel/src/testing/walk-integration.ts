import type { CommitId } from "../plan/plan.ts";
import { ID_MAX_CHARS, StreamIdSchema } from "../shared/ids.ts";
import type { IntegrationOutcome, StreamCommand } from "../state/commands.ts";
import { MAX_STREAMS_ENTERED_WITH } from "../state/events-trunk.ts";
import { isRoundOwed, type Progress } from "../state/progress.ts";
import { gatesReportsAt } from "./walk-conditions.ts";
import { CLASHING_WITH_TRUNK } from "./walk-examples.ts";

const ROUND_OWED = { kind: "round_owed" } as const;
const ENTERED_WITH_IN_A_WALK = ["price-list", "orders-page"].map((name) => StreamIdSchema.parse(name));

type CommitsOfMove = { readonly from: CommitId; readonly head: CommitId; readonly trunk: CommitId };
type IntegrationReport = Extract<StreamCommand, { readonly type: "ReportIntegration" }>;
type EnteredTogether = Omit<Extract<IntegrationOutcome, { readonly kind: "merged" }>, "kind" | "commit">;

function enteredTogetherAt(turn: number, trunkMovedTo: CommitId): EnteredTogether {
  const waysToEnter = [{}, { enteredWith: ENTERED_WITH_IN_A_WALK }];
  return waysToEnter[turn % 3] ?? { enteredWith: ENTERED_WITH_IN_A_WALK, trunkMovedTo };
}

export function enterWithAsManyAsMay({ enteredWith }: EnteredTogether): EnteredTogether {
  if (enteredWith === undefined) return {};
  const names = Array.from({ length: MAX_STREAMS_ENTERED_WITH }, (_, index) => `entered-${index}-`);
  return { enteredWith: names.map((name) => StreamIdSchema.parse(name.padEnd(ID_MAX_CHARS, "x"))) };
}

export function integrationReportsAt(
  state: Pick<Progress, "ask" | "owedRound">,
  turn: number,
  commits: { readonly merged: CommitId; readonly rebased: CommitId; readonly trunk: CommitId },
): IntegrationReport[] {
  const { ask } = state;
  const { merged, rebased, trunk } = commits;
  const isOwedRoundAnswered = isRoundOwed(state) && turn % 3 !== 2;
  const entered = { kind: "merged", commit: merged, ...enteredTogetherAt(turn, trunk) } as const;
  return [
    ...(isOwedRoundAnswered ? [{ type: "ReportIntegration", ask, outcome: ROUND_OWED } as const] : []),
    { type: "ReportIntegration", ask, outcome: entered },
    ...movedTrunkReportsAt(turn, ask, { from: merged, head: rebased, trunk }),
    { type: "ReportIntegration", ask, outcome: { kind: "gates_next" } },
  ];
}

export function movedTrunkReportsAt(
  turn: number,
  ask: number,
  { from, head, trunk }: CommitsOfMove,
): IntegrationReport[] {
  const onto = turn % 3 === 0 ? {} : { onto: trunk };
  const clashing = turn % 2 === 0 ? { clashing: CLASHING_WITH_TRUNK } : {};
  return [
    { type: "ReportIntegration", ask, outcome: { kind: "rebased", head, ...onto } },
    { type: "ReportIntegration", ask, outcome: { kind: "conflict", ...clashing } },
    {
      type: "ReportIntegration",
      ask,
      outcome: { kind: "joined", head, from, onto: trunk, files: CLASHING_WITH_TRUNK },
    },
  ];
}

export function lastGatesReportsAt(turn: number, ask: number, commits: CommitsOfMove): StreamCommand[] {
  return [...gatesReportsAt(turn, ask, commits.head, "checks"), ...movedTrunkReportsAt(turn, ask, commits)];
}
