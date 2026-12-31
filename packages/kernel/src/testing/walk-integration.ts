import type { CommitId } from "../plan/plan.ts";
import type { StreamCommand } from "../state/commands.ts";
import { isRoundOwed, type Progress } from "../state/progress.ts";
import { gatesReportsAt } from "./walk-conditions.ts";
import { CLASHING_WITH_TRUNK } from "./walk-examples.ts";

const ROUND_OWED = { kind: "round_owed" } as const;

type IntegrationReport = Extract<StreamCommand, { readonly type: "ReportIntegration" }>;

export function integrationReportsAt(
  state: Pick<Progress, "ask" | "owedRound">,
  turn: number,
  commits: { readonly merged: CommitId; readonly rebased: CommitId; readonly trunk: CommitId },
): IntegrationReport[] {
  const { ask } = state;
  const isOwedRoundAnswered = isRoundOwed(state) && turn % 3 !== 2;
  const onto = turn % 3 === 0 ? {} : { onto: commits.trunk };
  const clashing = turn % 2 === 0 ? { clashing: CLASHING_WITH_TRUNK } : {};
  return [
    ...(isOwedRoundAnswered ? [{ type: "ReportIntegration", ask, outcome: ROUND_OWED } as const] : []),
    { type: "ReportIntegration", ask, outcome: { kind: "merged", commit: commits.merged } },
    { type: "ReportIntegration", ask, outcome: { kind: "rebased", head: commits.rebased, ...onto } },
    { type: "ReportIntegration", ask, outcome: { kind: "conflict", ...clashing } },
    { type: "ReportIntegration", ask, outcome: { kind: "gates_next" } },
  ];
}

export function lastGatesReportsAt(
  turn: number,
  ask: number,
  commit: CommitId,
  trunk: CommitId,
): StreamCommand[] {
  const commits = { merged: commit, rebased: commit, trunk };
  const ofMovedTrunk = integrationReportsAt({ ask, owedRound: "none" }, turn, commits).filter(
    ({ outcome }) => outcome.kind === "rebased" || outcome.kind === "conflict",
  );
  return [...gatesReportsAt(turn, ask, commit, "checks"), ...ofMovedTrunk];
}
