import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Effect, effectsAfter } from "../effects/effects.ts";
import { type StreamCommand, StreamCommandSchema } from "../state/commands.ts";
import type { StreamEvent } from "../state/events.ts";
import type { Progress } from "../state/progress.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { checkingWholeChange } from "../testing/telling.ts";
import { apply, type Turn, walk, walkFrom } from "../testing/walk.ts";
import { isOfMend, leaveOutEventsOfMends } from "../testing/walk-mends.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 200, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

function leaveOutWordsOfMends(command: StreamCommand): StreamCommand {
  if (command.type === "ReportLocalGatesPassed") {
    const { mendWent: _mendWent, ...bare } = command;
    return bare;
  }
  if (command.type !== "ReportGates") return command;
  return StreamCommandSchema.parse({
    ...command,
    outcome: { ...command.outcome, mendWent: undefined, unnoticedChanges: undefined },
  });
}

function nameWhatIsSaidOfMend(event: StreamEvent, events: readonly StreamEvent[]): string[] {
  if (event.type === "ShortMendOpened") return ["opened"];
  if (event.type !== "MendWent") return [];
  const { way } = event;
  const isToldByRefusal = events.some(({ type }) => type === "GatesFailed");
  return [way.kind === "whole" && isToldByRefusal ? way.why.kind : `${way.kind}, as reported`];
}

function leaveOutUnnoticedChanges(event: StreamEvent): StreamEvent {
  if (event.type !== "GatesFailed") return event;
  const { unnoticedChanges: _unnoticedChanges, ...bare } = event;
  return bare;
}

function leaveOutMendOfRefusedRound({ refusedRound }: Progress): object {
  return { refusedRound: refusedRound && { ...refusedRound, openMend: undefined } };
}

function leaveOutOpenMends(state: StreamState): object {
  const withoutOpenMend =
    "openMend" in state
      ? { ...state, openMend: undefined, ...leaveOutMendOfRefusedRound(state) }
      : { ...state };
  if ("at" in withoutOpenMend) return { ...withoutOpenMend, at: leaveOutOpenMends(withoutOpenMend.at) };
  if ("endedAt" in withoutOpenMend && withoutOpenMend.endedAt !== undefined) {
    return { ...withoutOpenMend, endedAt: leaveOutOpenMends(withoutOpenMend.endedAt) };
  }
  return withoutOpenMend;
}

function leaveOutThatMendIsOpen(effect: Effect): Effect {
  if (effect.kind !== "RunGates") return effect;
  const { mendOpen: _mendOpen, ...bare } = effect;
  return bare;
}

function takeShortMendsAsWhole(command: StreamCommand): StreamCommand {
  if (command.type !== "ReportGates" || command.outcome.kind !== "passed") return command;
  if (command.outcome.mendWent?.kind !== "short") return command;
  const mendWent = { kind: "whole", why: { kind: "still_unnoticed" } } as const;
  return { ...command, outcome: { ...command.outcome, mendWent } };
}

async function forEveryWalk(
  judge: (before: StreamState, turns: readonly Turn[]) => void,
  tell: (command: StreamCommand) => StreamCommand = (command) => command,
) {
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      judge(ABSENT, walk(steps, limits, picks, true, tell));
      const checking = checkingWholeChange(limits);
      judge(checking, walkFrom(checking, steps, limits, picks, true, tell));
    }),
    SAME_WALKS_EVERY_TIME,
  );
}

describe("what a stream is told of the unnoticed changes of a refusal, and of how a mend that went the whole way did", () => {
  it("changes no attempt, no rung and nothing asked of the outside but that gates are told of it, and an older log, with none of it, folds as before", async () => {
    const reached = new Set<string>();
    await forEveryWalk((start, turns) => {
      let untold = start;
      for (const { before, command, policy: limits, events, after } of turns) {
        const bare = apply(untold, leaveOutWordsOfMends(command), limits);
        expect(bare.events).toStrictEqual(leaveOutEventsOfMends(events).map(leaveOutUnnoticedChanges));
        const asked = effectsAfter(before, events).effects.map(leaveOutThatMendIsOpen);
        expect(effectsAfter(untold, bare.events).effects).toStrictEqual(asked);
        expect(bare.after).toStrictEqual(leaveOutOpenMends(after));
        untold = bare.after;
        for (const event of events) for (const what of nameWhatIsSaidOfMend(event, events)) reached.add(what);
      }
    }, takeShortMendsAsWhole);
    expect([...reached].sort()).toEqual([
      "not_alone",
      "opened",
      "too_many_lines",
      "turned_off",
      "unreadable",
      "whole, as reported",
    ]);
  });

  it("is told between the refusal and what the ladder gives, or right before the gates of this machine passed", async () => {
    await forEveryWalk((_start, turns) => {
      for (const { events } of turns) {
        const place = events.findIndex(isOfMend);
        if (place === -1) continue;
        expect(events.filter(isOfMend)).toHaveLength(1);
        const [before, next] = [events[place - 1]?.type, events[place + 1]?.type];
        if (before === undefined) expect(["GatesPassed", "ChecksAwaited"]).toContain(next);
        else expect([before, place, next === undefined]).toEqual(["GatesFailed", 1, false]);
      }
    });
  });
});
