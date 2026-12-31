import { setTimeout as sleep } from "node:timers/promises";
import { LOOKS_BEFORE_GIVING_UP, PAUSE_AFTER_NO_ANSWER_MS } from "./constants.ts";
import { NoAnswerAboutProcesses } from "./no-answer.ts";
import { startOf } from "./process-table.ts";

type Look<Seen> = () => Promise<Seen>;

export async function lookUntilAnswered<Seen>(
  look: Look<Seen>,
  mostLooks = Number.POSITIVE_INFINITY,
): Promise<Seen> {
  for (let looks = 1; ; looks++) {
    try {
      return await look();
    } catch (error) {
      if (!(error instanceof NoAnswerAboutProcesses) || looks >= mostLooks) throw error;
    }
    await sleep(PAUSE_AFTER_NO_ANSWER_MS);
  }
}

export function lookAFewTimes<Seen>(look: Look<Seen>): Promise<Seen> {
  return lookUntilAnswered(look, LOOKS_BEFORE_GIVING_UP);
}

export function lookUpStartAFewTimes(pid: number): Promise<string | undefined> {
  return lookAFewTimes(() => startOf(pid));
}
