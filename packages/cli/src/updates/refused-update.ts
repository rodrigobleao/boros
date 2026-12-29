import { oneLine, type PrintedByUpdate, type RefusedUpdate } from "@boros/application";
import { visibleLinesPrinted } from "../history/history.ts";
import { shortCommitShown } from "../history/history-words.ts";
import { MAX_TROUBLE_CHARS } from "../shared/troubles.ts";

export type StageOfCommitGivenUp = Extract<RefusedUpdate["stage"], "putBack" | "trial">;

const REFUSAL_OF_EACH_STAGE = {
  take: "could not be taken into a copy of the code",
  install: "could not be installed",
  doctor: "was refused by its doctor",
  rehearsal: "was refused by its rehearsal of the gates",
} as const satisfies Readonly<Record<Exclude<RefusedUpdate["stage"], StageOfCommitGivenUp>, string>>;

type RefusedMove = Pick<RefusedUpdate, "tried" | "running" | "stage">;

export function describeRefusedMove({ tried, running, stage }: RefusedMove): string {
  const commit = `commit ${shortCommitShown(tried)}`;
  if (stage === "putBack")
    return `${commit} was given up with boros put-back, to run ${shortCommitShown(running)} again`;
  if (stage === "trial")
    return `${commit} was taken and did not prove itself, and ${shortCommitShown(running)} runs again`;
  return `${commit} ${REFUSAL_OF_EACH_STAGE[stage]}, and ${shortCommitShown(running)} went on running`;
}

export function describeTroubleOfRefusedMove(move: RefusedMove, { printed, kept }: PrintedByUpdate): string {
  const refusal = `This boros was not updated: ${describeRefusedMove(move)}.`;
  const said = oneLine(visibleLinesPrinted(printed).join(" "));
  if (said === "") return `${refusal} It said nothing.`;
  if (kept === "start") return `${refusal} It said: ${said}`;
  const opening = `${refusal} The last it said: `;
  // why: a trouble is cut at its end, and the last that a program printed says why it failed; held by "says the end of a long output of an install, where the cause is"
  return `${opening}${said.slice(-(MAX_TROUBLE_CHARS - opening.length))}`;
}
