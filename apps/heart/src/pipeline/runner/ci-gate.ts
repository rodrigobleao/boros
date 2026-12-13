import type { Card, Project } from "@boros/shared";
import type { CiVerdict } from "../../ci/classify";
import type { CardRunner } from "../runner";
import { CI_INCIDENT_WAIT, CI_RUNS, NO_CHECKS_POLLS } from "./support";

/** A red verdict the CI health can tell apart: infrastructure, flaky or code (FIX-97). */
type RedVerdict = Extract<CiVerdict, { startedAt: string | null }>;

/**
 * CI that did not run is not a failed card (FIX-97): a red CI is judged by why it is red. Infrastructure (jobs that ran
 * no step) and failures the CI health calls systemic make a running card wait for the project's CI incident, with its
 * pull request and without an agent slot, instead of blocking it.
 */
export class RunnerCiGate {
  /**
   * Wait for CI to finish and judge a red result. CI that ran before the project's CI recovered runs again, and so
   * does cancelled CI (most often no runner picked the job), up to CI_RUNS runs in all and, when the CI health can
   * tell, once per card and commit (FIX-254). A job that ran until its timeout is the code's failure and ends as
   * `failure` at once: its fang gets the job, the limit and the end of its log. Infrastructure, and a code
   * failure the CI health calls systemic, end as `cancelled` with the card marked as waiting for the incident
   * (ciWaits), when the card is a running card's run; everything else is the check state, as before.
   */
  async watchCi(
    this: CardRunner,
    project: Project,
    card: Card,
    branch: string,
  ): Promise<"success" | "failure" | "cancelled" | "none"> {
    const now = (): number => (this.d.now?.() ?? new Date()).getTime();
    const deadline = now() + (this.d.checksTimeoutMs ?? 60 * 60_000);
    const poll = this.d.checksPollMs ?? 20_000;
    const key = `${project.slug}/${card.id}`;
    let runs = 1;
    // Right after a push GitHub takes a few seconds to register the new commit's check runs: "none" then means "not
    // yet", not "this repository has no CI". Only a "none" that lasts NO_CHECKS_POLLS polls is believed.
    let none = 0;
    const again = async () => {
      runs++;
      await this.d.backend.rerunChecks(project, card, branch);
    };
    for (;;) {
      const state = await this.d.backend.checks(project, card, branch);
      if (state === "none" && ++none < NO_CHECKS_POLLS) {
        await new Promise((r) => setTimeout(r, poll));
        continue;
      }
      if (state === "success" || state === "none") return state;
      if (state !== "pending") {
        const v = await this.ciVerdict(project, card, branch);
        const recovered = this.d.ciHealth?.recoveredAt(project.slug) ?? null;
        const stale =
          v !== null && recovered !== null && v.startedAt !== null && Date.parse(v.startedAt) < recovered;
        // Only a running card waits for an incident; a red main's failures are main's own incident (FIX-110).
        const mayWait = this.active.has(key) && !(this.d.mainHealth?.known(project, card) ?? false);
        // One report per verdict: it counts the occurrence and, for cancelled CI, spends the one re-run.
        let reaction: ReturnType<NonNullable<typeof this.d.ciHealth>["report"]> | undefined;
        const react = () => {
          if (v !== null && reaction === undefined) reaction = this.d.ciHealth?.report(project, card, v);
          return reaction;
        };
        const waits = () => mayWait && react() === "wait";
        if (stale && runs < CI_RUNS) await again();
        else if (v?.kind === "code" && v.timeouts && v.timeouts.length > 0) return "failure";
        else if (v?.kind === "infrastructure") {
          if (waits()) {
            this.ciWaits.add(key);
            return "cancelled";
          }
          // Cancelled CI runs again once per card and commit; the second cancellation is the fang's (FIX-254).
          if (v.cancelled && v.sha) {
            if (react() === "rerun" && runs < CI_RUNS) await again();
            else return "failure";
          } else if (runs < CI_RUNS) await again();
          else return "cancelled";
        } else if (v?.kind === "code" && waits()) {
          this.ciWaits.add(key);
          return "cancelled";
        } else if (state === "cancelled" && runs < CI_RUNS) await again();
        else return state;
      }
      if (now() > deadline) return "failure";
      await new Promise((r) => setTimeout(r, poll));
    }
  }

  /** Why the card's CI is red, when the CI health can tell; null otherwise (the check state alone decides). */
  async ciVerdict(
    this: CardRunner,
    project: Project,
    card: Card,
    branch: string,
  ): Promise<RedVerdict | null> {
    const health = this.d.ciHealth;
    if (!health) return null;
    const v = await health.inspectCard(project, card, branch);
    return v.kind === "infrastructure" || v.kind === "flaky" || v.kind === "code" ? v : null;
  }

  /**
   * Hold a card with an open pull request while `holding()` says so: it is registered with the CI health (which re-runs
   * its CI when the incident closes, and frees its agent slot meanwhile) and its fang is told why once.
   */
  async holdForCi(
    this: CardRunner,
    project: Project,
    card: Card,
    branch: string,
    fang: string,
    holding: () => boolean,
  ): Promise<void> {
    const health = this.d.ciHealth;
    if (!health || !holding()) return;
    const leave = health.wait(project, card, branch);
    this.d.tell(project.slug, fang, CI_INCIDENT_WAIT);
    try {
      while (holding() && !this.cancelledWhy(project, card))
        await new Promise((r) => setTimeout(r, this.d.checksPollMs ?? 20_000));
    } finally {
      leave();
    }
  }
}
