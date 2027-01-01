import type { LostStartOfWork } from "../agent/lost-start.ts";
import type { StoredEvent } from "../ports.ts";

type Body = StoredEvent["body"];
type LossOfRun = Extract<Body, { readonly type: "WorkStartLost" }>;

type LossesInRow = {
  readonly ofRunsOver: readonly LossOfRun[];
  readonly toldSinceRunStarted: readonly LossOfRun[] | undefined;
};

const NO_LOSS_IN_ROW: LossesInRow = { ofRunsOver: [], toldSinceRunStarted: undefined };

function isReportOfAwaitedRun(body: Body): boolean {
  if (body.type === "PlaceGiven") return body.base !== undefined;
  return "usage" in body;
}

function addLossesOfAwaitedRun({ ofRunsOver, toldSinceRunStarted = [] }: LossesInRow): LossOfRun[] {
  const effectOfRun = toldSinceRunStarted.at(-1)?.effect;
  // why: what an earlier session lost may be told after this run was asked for, and before its own losses; held by "leaves out what an earlier session lost when it is told after the run was asked for"
  return [...ofRunsOver, ...toldSinceRunStarted.filter(({ effect }) => effect === effectOfRun)];
}

function readLossesAfter(row: LossesInRow, { body }: StoredEvent): LossesInRow {
  const { toldSinceRunStarted } = row;
  if (body.type === "RunStarted") return { ofRunsOver: addLossesOfAwaitedRun(row), toldSinceRunStarted: [] };
  if (body.type === "AnalystAsked")
    return { ofRunsOver: addLossesOfAwaitedRun(row), toldSinceRunStarted: undefined };
  if (body.type === "StreamReplanned") return NO_LOSS_IN_ROW;
  if (toldSinceRunStarted === undefined) return row;
  if (isReportOfAwaitedRun(body)) return NO_LOSS_IN_ROW;
  if (body.type !== "WorkStartLost" || body.work !== "run") return row;
  return { ...row, toldSinceRunStarted: [...toldSinceRunStarted, body] };
}

export function listLossesOfEarlierRuns(history: readonly StoredEvent[]): LostStartOfWork["ending"][] {
  return history.reduce(readLossesAfter, NO_LOSS_IN_ROW).ofRunsOver.map(({ ending }) => ending);
}
