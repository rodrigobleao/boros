import {
  countWithNoun,
  type giveOrderToDrain,
  type giveOrderToGoOn,
  type giveOrderToPause,
  MAX_STREAMS_NAMED_BY_DRAIN,
  nameScope,
  type OrderToHoldBack,
  type ScopeOfOrder,
  writeInstantAsDate,
} from "@boros/application";
import type { StreamId } from "@boros/kernel";
import { EXIT_FAILED, EXIT_OK } from "../constants.ts";
import type { HandedToCommandOfProject } from "./command-table.ts";
import { answerUnreadableValue, refuseWithSentence, streamGiven } from "./given.ts";
import { type CommandThatAnswersForTrial, refusedWhileVersionIsHeld } from "./held-command.ts";

export type PartsThatHoldBack = {
  readonly giveOrderToDrain: typeof giveOrderToDrain;
  readonly giveOrderToGoOn: typeof giveOrderToGoOn;
  readonly giveOrderToPause: typeof giveOrderToPause;
};

const WORDS_OF_ORDER: Readonly<Record<OrderToHoldBack["kind"], string>> = {
  drain: "the order to drain",
  pause: "the order to pause",
  unreadable: "an order that this boros cannot read",
};

function nameCommandThatLifts(scope: ScopeOfOrder): string {
  return scope.kind === "installation"
    ? "boros go --all"
    : `boros go --project <the file of the project ${scope.origin.project}>`;
}

function readScopeAsked({ asked, project }: HandedToCommandOfProject): ScopeOfOrder {
  if (asked.all) return { kind: "installation" };
  return { kind: "project", origin: { organization: project.organization, project: project.id } };
}

function describeStart(kind: "given" | "stood_already", { since }: OrderToHoldBack): string {
  return kind === "given" ? "from now on" : `already, since ${writeInstantAsDate(since)}`;
}

function sayOrderWithStart({ kind, since }: OrderToHoldBack): string {
  return `${writeInstantAsDate(since)}: ${WORDS_OF_ORDER[kind]}`;
}

function sayRefusedNames(
  { say }: HandedToCommandOfProject,
  scope: ScopeOfOrder,
  names: readonly StreamId[],
): number {
  for (const name of names)
    say(`refused: ${name} is no stream of ${nameScope(scope)}, so nothing was ordered`);
  return EXIT_FAILED;
}

async function drainWork(handed: HandedToCommandOfProject): Promise<number> {
  const { asked, opening, parts, say } = handed;
  const names: StreamId[] = [];
  for (const word of asked.wordsAfterCommand) {
    const stream = streamGiven(word);
    if (stream.kind !== "read") return answerUnreadableValue(stream);
    names.push(stream.value);
  }
  if (names.length > MAX_STREAMS_NAMED_BY_DRAIN)
    return refuseWithSentence(
      `drain names at most ${countWithNoun(MAX_STREAMS_NAMED_BY_DRAIN, "stream")}, and was given ${names.length}`,
    );
  const scope = readScopeAsked(handed);
  const answer = await parts.giveOrderToDrain(opening.open(), scope, names);
  if (answer.kind === "refused") return sayRefusedNames(handed, scope, answer.namesOutsideScope);
  const { goingOn, waiting } = answer.streams;
  say(
    `${nameScope(scope)} is draining ${describeStart(answer.kind, answer.order)}: ${countWithNoun(goingOn, "stream")} going on, ${waiting} waiting`,
  );
  return EXIT_OK;
}

function refuseWordAfter(command: string, word: string): number {
  return refuseWithSentence(`${JSON.stringify(word)}: ${command} takes no word after it`);
}

async function pauseWork(handed: HandedToCommandOfProject): Promise<number> {
  const { asked, opening, parts, say, complain } = handed;
  if (asked.argument !== undefined) return refuseWordAfter("pause", asked.argument);
  const scope = readScopeAsked(handed);
  const answer = await parts.giveOrderToPause(opening.open(), scope);
  if (answer.kind === "refused") return sayRefusedNames(handed, scope, answer.namesOutsideScope);
  say(
    `${nameScope(scope)} is paused ${describeStart(answer.kind, answer.order)}: runs and gates under way that were ended, with their work kept: ${answer.ended}`,
  );
  for (const why of answer.notEnded) complain(why);
  return answer.notEnded.length === 0 ? EXIT_OK : EXIT_FAILED;
}

async function goOnWithWork(handed: HandedToCommandOfProject): Promise<number> {
  const { asked, opening, parts, say } = handed;
  if (asked.argument !== undefined) return refuseWordAfter("go", asked.argument);
  const scope = readScopeAsked(handed);
  const answer = await parts.giveOrderToGoOn(opening.open(), scope);
  const held = nameScope(scope);
  if (answer.kind === "none_stood")
    say(`nothing to lift: no order to drain or to pause stands for ${held} itself`);
  else say(`lifted for ${held}, where it stood since ${sayOrderWithStart(answer.order)}`);
  for (const order of answer.stillStanding)
    say(
      `still held for ${nameScope(order.scope)} since ${sayOrderWithStart(order)}, which ${nameCommandThatLifts(order.scope)} lifts`,
    );
  if (answer.kind === "lifted" && answer.stillStanding.length === 0)
    say(`the work of ${held} goes on where it was`);
  if (answer.kind === "lifted" && answer.stillStanding.length > 0 && asked.all)
    say("the work of the other projects goes on where it was");
  return EXIT_OK;
}

export const COMMANDS_THAT_HOLD_BACK: Readonly<
  Record<"drain" | "pause" | "go", CommandThatAnswersForTrial<HandedToCommandOfProject>>
> = {
  drain: refusedWhileVersionIsHeld(drainWork),
  pause: refusedWhileVersionIsHeld(pauseWork),
  go: refusedWhileVersionIsHeld(goOnWithWork),
};
