import { z } from "zod";
import type { StoredEvent } from "../ports.ts";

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
  /**
   * The steps whose failure someone was asked to explain, the ones that got an answer, and of those
   * the ones that were committed afterwards. A diagnosis finishes no step: this says what it was worth.
   * `replanned` counts the answered steps that were not committed and for which a new plan was then
   * asked: the diagnosis sent them on to a new plan, which is not the same as being of no help. A step
   * counts in at most one of `finished` and `replanned`.
   */
  diagnosis: z.object({ asked: count, answered: count, finished: count, replanned: count }),
  /** The steps that were handed to the rescue, and the ones that the rescue finished. */
  rescue: RungSchema,
  /**
   * The steps that each contender was handed, by its place in the policy, and the ones it finished.
   * A contender that the policy names is here also when no step reached it.
   */
  contenders: z.array(RungSchema),
  replan: RungSchema,
});
export type LadderReport = z.infer<typeof LadderReportSchema>;

/** The rung a step is on: its own attempts, the rescue, or the place of a contender. */
type Rung = "attempts" | "rescue" | number;

/** One step of one plan: the rungs it reached, the one it is on, and the one that finished it. */
export type Climb = { readonly reached: Set<Rung>; on: Rung; solvedOn: Rung | undefined };

/**
 * How the steps of one stream climbed, read from its events in order. A step that a new plan
 * replaced and the step that took its place are two steps, and a step that was committed and then
 * repaired for a review is one.
 */
export class Climbs {
  readonly steps: Climb[] = [];
  replans = 0;
  replansCarriedOut = 0;
  /**
   * The steps whose failure someone was asked to explain, the ones that got an answer, and the ones
   * for which a new plan was asked after that answer, in the same plan.
   */
  readonly asked = new Set<Climb>();
  readonly answered = new Set<Climb>();
  readonly replanned = new Set<Climb>();
  /** The steps that had a run repeated, and the ones that were committed, whatever came after. */
  readonly repeated = new Set<Climb>();
  readonly sealed = new Set<Climb>();
  private current = new Map<number, Climb>();
  private stepAtLadderEnd = 0;
  private isWithoutNewPlan = false;
  private replansThatNeverCame = 0;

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

  private countForOwnAttemptsAgain(climb: Climb): void {
    climb.on = "attempts";
    this.repeated.add(climb);
  }

  private countNewPlanThatNeverCame(): void {
    if (this.isWithoutNewPlan) this.replansThatNeverCame += 1;
    this.isWithoutNewPlan = false;
  }

  take(body: StoredEvent["body"]): void {
    switch (body.type) {
      case "RunStarted":
        this.at(body.step);
        return;
      case "AnalystAskedAtLadderEnd":
        this.stepAtLadderEnd = body.step;
        return;
      case "AnalystSaidGoOnAtLadderEnd":
        this.countForOwnAttemptsAgain(this.at(this.stepAtLadderEnd));
        this.countNewPlanThatNeverCame();
        return;
      case "AnalystSaidReplan":
        this.countNewPlanThatNeverCame();
        return;
      case "DiagnosisStarted":
        this.asked.add(this.at(body.step));
        return;
      case "StepDiagnosed":
        this.answered.add(this.at(body.step));
        return;
      case "StepRetryGranted":
        this.repeated.add(this.at(body.step));
        this.handed(body.step, body.rescue ? "rescue" : body.contender);
        return;
      case "StepSealed":
        this.sealed.add(this.at(body.step));
        this.at(body.step).solvedOn = this.at(body.step).on;
        return;
      case "ReplanningStarted": {
        if (body.feedback.kind === "asked_by_analyst") return;
        this.replans += 1;
        const climb = this.current.get(body.step);
        if (climb && this.answered.has(climb)) this.replanned.add(climb);
        return;
      }
      case "StreamReplanned":
        this.current = new Map();
        return;
      case "ReplanningFailed":
        this.isWithoutNewPlan = true;
        return;
      case "StreamParked":
        if (body.reason !== "cancelled") this.isWithoutNewPlan = false;
        return;
      case "ChangeAssessed":
        this.replansCarriedOut = this.replans - this.replansThatNeverCame;
        return;
      default:
        return;
    }
  }
}

/** How the steps of a stream climbed, each step of each plan of the stream counted once. */
export function climbsOf(history: readonly StoredEvent[]): Climbs {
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

/**
 * The report of the ladder over the streams given, each as its events in order. `named` is how many
 * contenders the policy names: each has its count, with zeros when no step reached it.
 */
export function ladderOf(histories: readonly (readonly StoredEvent[])[], named: number): LadderReport {
  const climbs = histories.map(climbsOf);
  const steps = climbs.flatMap((each) => each.steps);
  const sum = (counts: readonly number[]) => counts.reduce((total, each) => total + each, 0);
  const places = steps.flatMap((step) => [...step.reached].filter((rung) => typeof rung === "number"));
  // The places are counted from zero, so the one after the last that was reached says how many there are.
  const length = Math.max(named, ...places.map((place) => place + 1));
  const contenders = Array.from({ length }, (_, place) => rungCount(steps, place));
  const answered = climbs.flatMap((each) => [...each.answered]);
  const replanned = climbs.flatMap((each) => [...each.replanned]);
  return {
    attempts: rungCount(steps, "attempts"),
    diagnosis: {
      asked: sum(climbs.map((each) => each.asked.size)),
      answered: answered.length,
      finished: answered.filter((step) => step.solvedOn !== undefined).length,
      replanned: replanned.filter((step) => step.solvedOn === undefined).length,
    },
    rescue: rungCount(steps, "rescue"),
    contenders,
    replan: {
      reached: sum(climbs.map((each) => each.replans)),
      solved: sum(climbs.map((each) => each.replansCarriedOut)),
    },
  };
}
