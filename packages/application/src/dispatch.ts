import {
  CommandIdSchema,
  type CommandMeta,
  type GateOutcome,
  MAX_GATE_DETAIL_CHARS,
  MAX_SUMMARY_CHARS,
  type StreamCommand,
} from "@boros/kernel";
import { carryOutRun } from "./carry-out-run.ts";
import { handleCommand } from "./handle-command.ts";
import type { Application, Origin, PendingEffect } from "./ports.ts";

/**
 * How many times carrying out an effect may fail before boros gives it up and tells the stream.
 * An adapter that fails three times in a row is not having a bad moment.
 */
const MAX_EFFECT_ATTEMPTS = 3;

type Attempt =
  | { readonly kind: "done"; readonly report: StreamCommand }
  | { readonly kind: "failed"; readonly why: string };

/** What stands where the start of the output of a gate was cut, so nobody takes the rest for all of it. */
const CUT_MARK = "[the start of the output is not shown]\n";

/** A failing check says what failed in its last lines, so the end of its output is what is kept. */
function withTail(outcome: GateOutcome): GateOutcome {
  if (outcome.kind === "passed" || outcome.detail.length <= MAX_GATE_DETAIL_CHARS) return outcome;
  const kept = outcome.detail.slice(CUT_MARK.length - MAX_GATE_DETAIL_CHARS);
  return { ...outcome, detail: `${CUT_MARK}${kept}` };
}

/** A command that boros issues by itself, on behalf of the organization and project of the stream. */
export function systemCommandMeta(app: Pick<Application, "clock" | "ids">, origin: Origin): CommandMeta {
  return {
    id: CommandIdSchema.parse(app.ids.next()),
    organization: origin.organization,
    project: origin.project,
    actor: { kind: "system" },
    issuedAt: app.clock.now(),
  };
}

/** Carries out one effect through the ports, and turns the answer into the report for the stream. */
async function perform(app: Application, pending: PendingEffect): Promise<StreamCommand> {
  const project = app.projects.find(pending.origin.project);
  if (!project) throw new Error(`The project ${pending.origin.project} is not registered.`);
  const { effect, stream } = pending;
  switch (effect.kind) {
    case "ExecuteRun":
      return carryOutRun(app, project, pending, effect);
    case "RunGates": {
      const workspace = await app.workspaces.locate(project, stream);
      const ref = { stream, id: pending.id };
      // The setup comes first: what the run changed may need installing before it can be checked.
      const gates = [...project.setup, ...project.gates];
      const outcome = await app.gates.run({ ref, workspace, gates, environment: project.environment });
      return { type: "ReportGates", purpose: effect.purpose, outcome: withTail(outcome) };
    }
    case "SealStep": {
      const { step, attempt, title } = effect;
      const commit = await app.workspaces.seal(project, stream, { step, attempt, title });
      return { type: "ReportSeal", step, commit };
    }
    case "Integrate":
      return {
        type: "ReportIntegration",
        outcome: await app.workspaces.integrate(project, stream, effect.head),
      };
  }
}

async function attempt(app: Application, pending: PendingEffect): Promise<Attempt> {
  try {
    return { kind: "done", report: await perform(app, pending) };
  } catch (error) {
    return { kind: "failed", why: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Carries out the oldest pending effect. The report and the completion of the effect are recorded in
 * one transaction. If the process dies after the effect ran and before that transaction, the effect
 * is still pending and runs again: that is why every effect must give the same result when repeated.
 */
export async function dispatchNext(app: Application): Promise<"dispatched" | "idle"> {
  const pending = app.store.transaction((tx) => tx.oldestPendingEffect());
  if (!pending) return "idle";
  const result = await attempt(app, pending);
  app.store.transaction((tx) => {
    if (result.kind === "failed" && tx.countEffectFailure(pending.id, result.why) < MAX_EFFECT_ATTEMPTS) {
      return;
    }
    const report: StreamCommand =
      result.kind === "done"
        ? result.report
        : { type: "ReportEffectFailure", why: result.why.slice(0, MAX_SUMMARY_CHARS) };
    handleCommand(app, tx, systemCommandMeta(app, pending.origin), pending.stream, report);
    tx.completeEffect(pending.id);
  });
  return "dispatched";
}
