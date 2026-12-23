import { z } from "zod";
import type { StoredEvent } from "./ports.ts";

const count = z.number().int().nonnegative();

/** One rung of the ladder: how many steps reached it, and how many of those it finished. */
const RungSchema = z.object({ reached: count, solved: count });
type RungCount = z.infer<typeof RungSchema>;

/**
 * How far the steps had to climb the ladder, and where they were finished. A decision record says
 * that each rung has its success rate measured, and that a rung that does not solve is removed:
 * these are the numbers for it.
 */
export const LadderReportSchema = z.object({
  /** The steps that had a run, and the ones that the hands that started them finished. */
  attempts: RungSchema,
  /** The steps that were diagnosed or handed to the rescue, and the ones that the rescue finished. */
  rescue: RungSchema,
  /** The steps that each contender was handed, by its place in the policy, and the ones it finished. */
  contenders: z.array(RungSchema),
  /** The new plans of what was left that were asked for, and the ones whose steps were all committed. */
  replan: RungSchema,
});
export type LadderReport = z.infer<typeof LadderReportSchema>;

/** The rung a step is on: its own attempts, the rescue, or the place of a contender. */
type Rung = "attempts" | "rescue" | number;

/** One step of one plan: the rungs it reached, the one it is on, and the one that finished it. */
type Climb = { readonly reached: Set<Rung>; on: Rung; solvedOn: Rung | undefined };

/**
 * How the steps of one stream climbed, read from its events in order. A step that a new plan
 * replaced and the step that took its place are two steps, and a step that was committed and then
 * repaired for a review is one.
 */
class Climbs {
  readonly steps: Climb[] = [];
  /** The new plans that were asked for, and how many of them had every step committed afterwards. */
  replans = 0;
  replansCarriedOut = 0;
  private current = new Map<number, Climb>();

  private at(step: number): Climb {
    const known = this.current.get(step);
    if (known) return known;
    const started: Climb = { reached: new Set(["attempts"]), on: "attempts", solvedOn: undefined };
    this.current.set(step, started);
    this.steps.push(started);
    return started;
  }

  /** A step that is handed over is on another rung, which has not finished it yet. */
  private handed(step: number, to: Rung | undefined): void {
    if (to === undefined) return;
    const climb = this.at(step);
    climb.reached.add(to);
    climb.on = to;
    climb.solvedOn = undefined;
  }

  take(body: StoredEvent["body"]): void {
    switch (body.type) {
      case "RunStarted":
        this.at(body.step);
        return;
      case "DiagnosisStarted":
        this.at(body.step).reached.add("rescue");
        return;
      case "StepRetryGranted":
        this.handed(body.step, body.rescue ? "rescue" : body.contender);
        return;
      case "StepSealed":
        this.at(body.step).solvedOn = this.at(body.step).on;
        return;
      case "ReplanningStarted":
        this.replans += 1;
        return;
      case "StreamReplanned":
        this.current = new Map();
        return;
      case "ChangeAssessed":
        // Every step is committed: each new plan that was asked for so far was carried out.
        this.replansCarriedOut = this.replans;
        return;
      default:
        return;
    }
  }
}

function climbsOf(history: readonly StoredEvent[]): Climbs {
  const climbs = new Climbs();
  for (const { body } of history) climbs.take(body);
  return climbs;
}

function rungCount(steps: readonly Climb[], rung: Rung): RungCount {
  return {
    reached: steps.filter((step) => step.reached.has(rung)).length,
    solved: steps.filter((step) => step.solvedOn === rung).length,
  };
}

/** The report of the ladder over the streams given, each as its events in order. */
export function ladderOf(histories: readonly (readonly StoredEvent[])[]): LadderReport {
  const climbs = histories.map(climbsOf);
  const steps = climbs.flatMap((each) => each.steps);
  const sum = (counts: readonly number[]) => counts.reduce((total, each) => total + each, 0);
  const places = steps.flatMap((step) => [...step.reached].filter((rung) => typeof rung === "number"));
  // The places are counted from zero, so the one after the last that was reached says how many there are.
  const length = Math.max(0, ...places.map((place) => place + 1));
  const contenders = Array.from({ length }, (_, place) => rungCount(steps, place));
  return {
    attempts: rungCount(steps, "attempts"),
    rescue: rungCount(steps, "rescue"),
    contenders,
    replan: {
      reached: sum(climbs.map((each) => each.replans)),
      solved: sum(climbs.map((each) => each.replansCarriedOut)),
    },
  };
}
