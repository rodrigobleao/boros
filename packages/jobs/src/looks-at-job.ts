import { z } from "zod";
import { type AnswerAboutProcess, AnswerAboutProcessSchema } from "./answers-about-process.ts";
import { LONGEST_TEXT_OF_LOOK_CHARS, MOST_LOOKS_KEPT_OF_START } from "./constants.ts";
import { type JobRecord, lastSignOfLife } from "./job-files.ts";
import { askAboutProcess, startToldByAnswer } from "./process-table.ts";
import { startMeasuringTimeTaken } from "./time-taken.ts";

export const LookAtJobSchema = z.object({
  lookedAtMs: z.number(),
  tookMs: z.number(),
  lastSignOfLifeAgeMs: z.number().optional(),
  answer: AnswerAboutProcessSchema,
});
export type LookAtJob = z.infer<typeof LookAtJobSchema>;

function cutTextOfLook(text: string): string {
  return text.slice(0, LONGEST_TEXT_OF_LOOK_CHARS);
}

function cutTextsOfAnswer(answer: AnswerAboutProcess): AnswerAboutProcess {
  switch (answer.kind) {
    case "ps_exited": {
      const { complaint } = answer;
      const cut = { ...answer, printed: cutTextOfLook(answer.printed) };
      return complaint === undefined ? cut : { ...cut, complaint: cutTextOfLook(complaint) };
    }
    case "ps_signalled":
    case "ps_cut_before_exit":
      return { ...answer, printed: cutTextOfLook(answer.printed) };
    case "proc_read":
      return { ...answer, stat: cutTextOfLook(answer.stat) };
    case "ps_not_asked":
    case "proc_has_none":
    case "proc_not_read":
      return { ...answer, why: cutTextOfLook(answer.why) };
  }
}

function ageOfLastSignOfLife(dir: string, nowMs: number): Pick<LookAtJob, "lastSignOfLifeAgeMs"> {
  const lastSignMs = lastSignOfLife(dir);
  return lastSignMs === undefined ? {} : { lastSignOfLifeAgeMs: Math.round(nowMs - lastSignMs) };
}

function addLookWithinBound(looks: readonly LookAtJob[], look: LookAtJob): LookAtJob[] {
  if (looks.length < MOST_LOOKS_KEPT_OF_START) return [...looks, look];
  return [...looks.slice(0, 1), ...looks.slice(2), look];
}

export type LeaderLookedFor =
  { readonly kind: "alive" } | { readonly kind: "gone"; readonly looks: readonly LookAtJob[] };

export class LooksForLeader {
  private readonly dir: string;
  private sinceFirstGone: readonly LookAtJob[];

  constructor(dir: string, looksBefore: readonly LookAtJob[]) {
    this.dir = dir;
    this.sinceFirstGone = looksBefore;
  }

  async lookForLeader({ pid, startedAt }: JobRecord): Promise<LeaderLookedFor> {
    const lookedAtMs = Date.now();
    const age = ageOfLastSignOfLife(this.dir, lookedAtMs);
    const measureTimeTakenMs = startMeasuringTimeTaken();
    const answer = await askAboutProcess(pid);
    const look = { lookedAtMs, tookMs: measureTimeTakenMs(), ...age, answer: cutTextsOfAnswer(answer) };
    const looks = addLookWithinBound(this.sinceFirstGone, look);
    if (this.sinceFirstGone.length > 0) this.sinceFirstGone = looks;
    if (startToldByAnswer(pid, answer) === startedAt) return { kind: "alive" };
    return { kind: "gone", looks };
  }
}
