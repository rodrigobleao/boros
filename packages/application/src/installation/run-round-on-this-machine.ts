import type { EffectRef } from "../agent/run-contract.ts";
import { describeFailureToRecord, subjectThatMayWorkAgain } from "../log/troubles.ts";
import type { Application, GateRequest } from "../ports.ts";

type AppThatNotesRounds = Pick<Application, "gates" | "store" | "clock" | "troubles">;

const SUBJECT_OF_NOTE = subjectThatMayWorkAgain("the note of the last check that ran out of time");

async function noteRoundOutOfTime(app: AppThatNotesRounds, round: EffectRef): Promise<void> {
  const at = app.clock.now();
  const notKept = await describeFailureToRecord(
    app.store.transaction((tx) => tx.noteCheckOutOfTime({ round, at })),
  );
  app.troubles.tell(
    SUBJECT_OF_NOTE,
    notKept.map((words) => `The round ${round.id} of the stream ${round.stream} ran out of time. ${words}`),
  );
}

export async function runRoundOnThisMachine(app: AppThatNotesRounds, request: GateRequest) {
  const ending = await app.gates.runRound(request);
  if (ending.ranOutOfTime) await noteRoundOutOfTime(app, request.ref);
  return ending;
}
