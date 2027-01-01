import { CommandIdSchema, type StreamCommand } from "@boros/kernel";
import { type LeftByWork, stopStrays, workOf } from "../agent/work.ts";
import { handleCommand, systemCommandMeta } from "../log/handle-command.ts";
import { originOf } from "../log/history.ts";
import { logOf } from "../log/log.ts";
import { saidBy, subjectThatEnded } from "../log/troubles.ts";
import type { Application, PendingEffect, Work } from "../ports.ts";

export const TROUBLE_SUBJECT_OF_PROCESSES_LEFT = "the processes left by";
const ALL_ENDED_WORK = "all the work that ended";

type Teller = Pick<
  Application,
  "store" | "underWay" | "troubles" | "clock" | "ids" | "policy" | "startConditions"
>;

type ToldOfStart = Exclude<LeftByWork, { readonly kind: "failed" }>;

const FACT_NAMED_IN_COMMAND_ID = { ended: "processesEndedAfter", lost: "startLostOf" } as const;

function describeFactForCommandId({ kind, work, start }: ToldOfStart): string {
  const { stream, id: effect } = work.ref;
  return JSON.stringify({ [FACT_NAMED_IN_COMMAND_ID[kind]]: work.kind, stream, effect, start });
}

function commandThatRecordsFact(told: ToldOfStart): StreamCommand {
  const ofWork = { work: told.work.kind, effect: told.work.ref.id };
  switch (told.kind) {
    case "ended":
      return { type: "RecordProcessesEnded", ...ofWork, count: told.count };
    case "lost":
      return { type: "RecordWorkStartLost", ...ofWork, ...told.lost };
  }
}

function tellStreamOfItsStart(app: Teller, told: ToldOfStart): Promise<void> {
  const { stream } = told.work.ref;
  return app.store.transaction(async (tx) => {
    const { history, state } = await logOf(tx, stream);
    const origin = originOf(history);
    // why: a stream whose log cannot be read rejects the command, which would be a duplicate once the log is mended; held by "is told to a stream whose log could not be read once that log is mended"
    if (origin === undefined || state.status === "inconsistent") return;
    const id = CommandIdSchema.parse(app.ids.of(describeFactForCommandId(told)));
    const meta = { ...systemCommandMeta(app, origin), id };
    await handleCommand(app, tx, meta, stream, commandThatRecordsFact(told));
  });
}

async function answerFailureAsLeft(asked: Promise<LeftByWork[]>): Promise<LeftByWork[]> {
  try {
    return await asked;
  } catch (failure) {
    const why = `What ended work left could not be looked for, and may still be running: ${saidBy(failure)}`;
    return [{ kind: "failed", why }];
  }
}

async function tellWhatWasLeft(app: Teller, by: string, asked: Promise<LeftByWork[]>): Promise<void> {
  const left = await answerFailureAsLeft(asked);
  for (const each of left) if (each.kind !== "failed") await tellStreamOfItsStart(app, each);
  const wrong = left.flatMap((each) => (each.kind === "failed" ? [each.why] : []));
  app.troubles.tell(subjectThatEnded(`${TROUBLE_SUBJECT_OF_PROCESSES_LEFT} ${by}`), wrong);
}

export async function endStraysAndWhatWorkLeft(app: Teller): Promise<void> {
  await stopStrays(app);
  await tellWhatWasLeft(app, ALL_ENDED_WORK, app.underWay.endProcessesLeftByEndedWork());
}

export function nameWorkInTrouble({ kind, ref }: Work): string {
  return `the ${kind} ${ref.id} of the stream ${ref.stream}`;
}

export async function tellWhatEffectLeftRunning(app: Teller, pending: PendingEffect): Promise<void> {
  for (const work of workOf(pending))
    await tellWhatWasLeft(app, nameWorkInTrouble(work), app.underWay.processesEndedAfterWork(work));
}
