import { CommandIdSchema } from "@boros/kernel";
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

type EndedAfterStart = Extract<LeftByWork, { readonly kind: "ended" }>;

function describeStartForCommandId({ work: { kind, ref }, start }: EndedAfterStart): string {
  return JSON.stringify({ processesEndedAfter: kind, stream: ref.stream, effect: ref.id, start });
}

function tellStreamOfProcessesEnded(app: Teller, ended: EndedAfterStart): Promise<void> {
  const { work, count } = ended;
  const { stream, id: effect } = work.ref;
  return app.store.transaction(async (tx) => {
    const { history, state } = await logOf(tx, stream);
    const origin = originOf(history);
    // why: a stream whose log cannot be read rejects the command, which would be a duplicate once the log is mended; held by "is told to a stream whose log could not be read once that log is mended"
    if (origin === undefined || state.status === "inconsistent") return;
    const id = CommandIdSchema.parse(app.ids.of(describeStartForCommandId(ended)));
    const meta = { ...systemCommandMeta(app, origin), id };
    await handleCommand(app, tx, meta, stream, {
      type: "RecordProcessesEnded",
      work: work.kind,
      effect,
      count,
    });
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
  for (const each of left) if (each.kind === "ended") await tellStreamOfProcessesEnded(app, each);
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
