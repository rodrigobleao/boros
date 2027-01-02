import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter } from "../../effects/effects.ts";
import { plan, policy } from "../../testing/arbitraries.ts";
import { apply, type Turn, walk } from "../../testing/walk.ts";
import type { StreamCommand } from "../commands.ts";
import type { StreamEvent } from "../events.ts";

const CONDITIONS = ["base", "commit", "gates", "remote", "trunkUnder", "times", "onto"] as const;

const FIELDS_OF_EACH_EVENT = {
  RunSucceeded: ["base"],
  RunFailed: ["base"],
  RunWithoutTurn: ["base"],
  RunOutOfReach: ["base"],
  RunPastLimit: ["base"],
  RunBlockedOutside: ["base"],
  RunPostponed: ["base"],
  PlaceGiven: ["base"],
  RequestCalledInvalid: ["base"],
  "GatesPassed of a step": ["commit", "gates", "remote", "trunkUnder", "times"],
  "GatesPassed of a change": ["commit", "gates", "remote", "trunkUnder"],
  "GatesPassed of an integration": ["commit", "gates", "remote", "trunkUnder", "times"],
  "GatesPassed of an entry": ["commit", "gates", "remote", "trunkUnder", "times"],
  GatesFailed: ["trunkUnder", "times"],
  GatesAskedAgain: ["trunkUnder", "times"],
  GatesCouldNotRun: ["times"],
  ChecksAwaited: ["times"],
  StreamRebased: ["onto"],
} as const;

const NAME_OF_PASSED_ROUND = {
  step: "GatesPassed of a step",
  change: "GatesPassed of a change",
  integration: "GatesPassed of an integration",
  entry: "GatesPassed of an entry",
} as const;

const SAME_WALKS_EVERY_TIME = { numRuns: 600, seed: 1 };

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

function conditionsIn(holder: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(holder).filter(([key]) => CONDITIONS.some((name) => name === key)),
  );
}

function conditionsReportedBy(command: StreamCommand): Record<string, unknown> {
  if (command.type === "ReportRun") return conditionsIn(command);
  if (command.type === "ReportGates") return conditionsIn(command.outcome);
  if (command.type === "ReportLocalGatesPassed") return conditionsIn(command);
  if (command.type === "ReportIntegration") return conditionsIn(command.outcome);
  return {};
}

function reportWithoutConditions(command: StreamCommand): StreamCommand {
  if (command.type === "ReportRun") {
    const { base: _base, ...bare } = command;
    return bare;
  }
  if (command.type === "ReportGates" && command.outcome.kind === "passed") {
    const { mendWent } = command.outcome;
    return { ...command, outcome: { kind: "passed", ...(mendWent === undefined ? {} : { mendWent }) } };
  }
  if (command.type === "ReportGates" && command.outcome.kind === "failed") {
    const { trunkUnder: _, times: _times, ...outcome } = command.outcome;
    return { ...command, outcome };
  }
  if (command.type === "ReportGates" && command.outcome.kind === "could_not_run") {
    const { times: _, ...outcome } = command.outcome;
    return { ...command, outcome };
  }
  if (command.type === "ReportLocalGatesPassed") {
    const { times: _, ...bare } = command;
    return bare;
  }
  if (command.type === "ReportIntegration" && command.outcome.kind === "rebased") {
    return { ...command, outcome: { kind: "rebased", head: command.outcome.head } };
  }
  return command;
}

function nameOfEventWithConditions(event: StreamEvent): keyof typeof FIELDS_OF_EACH_EVENT | undefined {
  switch (event.type) {
    case "RunSucceeded":
    case "RunFailed":
    case "RunWithoutTurn":
    case "RunOutOfReach":
    case "RunPastLimit":
    case "RunBlockedOutside":
    case "RunPostponed":
    case "PlaceGiven":
    case "RequestCalledInvalid":
    case "GatesFailed":
    case "GatesAskedAgain":
    case "GatesCouldNotRun":
    case "ChecksAwaited":
    case "StreamRebased":
      return event.type;
    case "GatesPassed":
      return NAME_OF_PASSED_ROUND[event.purpose];
    default:
      return undefined;
  }
}

function eventWithoutConditions(event: StreamEvent): object {
  if (nameOfEventWithConditions(event) === undefined) return event;
  return Object.fromEntries(
    Object.entries(event).filter(([key]) => !CONDITIONS.some((name) => name === key)),
  );
}

function conditionsSaidAndLeftOut({ command, events }: Turn): string[] {
  const reported = conditionsReportedBy(command);
  return events.flatMap((event) => {
    const name = nameOfEventWithConditions(event);
    if (name === undefined) return [];
    return FIELDS_OF_EACH_EVENT[name].map(
      (field) => `${name}, ${field} ${field in reported ? "said" : "left out"}`,
    );
  });
}

async function forEveryTurnOfTheWalks(judge: (turn: Turn) => void) {
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      for (const turn of walk(steps, limits, picks, true)) {
        judge(turn);
        if (turn.before.status !== "running" || turn.command.type !== "ReportRun") continue;
        judge(apply(apply(turn.before, { type: "GivePlace" }, limits).after, turn.command, limits));
      }
    }),
    SAME_WALKS_EVERY_TIME,
  );
}

describe("the event of a run that ended, of gates that passed or refused, or of a stream that was rebased", () => {
  it("holds exactly the conditions that its report said, and nothing for one that the report left out", async () => {
    await forEveryTurnOfTheWalks(({ command, events }) => {
      for (const event of events) {
        const isJudged = nameOfEventWithConditions(event) !== undefined;
        if (isJudged) expect(conditionsIn(event)).toStrictEqual(conditionsReportedBy(command));
      }
    });
  });

  it("is reached by the walks with each of its conditions said, and with each left out", async () => {
    const seen = new Set<string>();
    await forEveryTurnOfTheWalks((turn) => {
      for (const condition of conditionsSaidAndLeftOut(turn)) seen.add(condition);
    });
    const wanted = Object.entries(FIELDS_OF_EACH_EVENT).flatMap(([name, fields]) =>
      fields.flatMap((field) => [`${name}, ${field} said`, `${name}, ${field} left out`]),
    );
    expect([...seen].sort()).toEqual(wanted.sort());
  });
});

describe("a report that says none of the conditions", () => {
  it("gives the same events but for them, leaves the stream in the same state, and asks for the same effects without the times", async () => {
    await forEveryTurnOfTheWalks(({ before, command, policy: decidedUnder, events, after }) => {
      const bare = apply(before, reportWithoutConditions(command), decidedUnder);
      expect(bare.events).toStrictEqual(events.map(eventWithoutConditions));
      expect(bare.after).toStrictEqual(after);
      if ("times" in conditionsReportedBy(command)) {
        expect(effectsAfter(before, bare.events)).toStrictEqual(effectsAfter(before, events));
      }
    });
  });
});
