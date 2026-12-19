import type { Card, Project } from "@boros/shared";
import { z } from "zod";
import type { CiVerdict, InfraCause } from "../../ci/classify";
import type { Db } from "../../db/database";
import type { CardRunner } from "../runner";
import { forgetLoop } from "./loop-guard";
import { CI_INCIDENT_WAIT, CI_RUNS, NO_CHECKS_POLLS } from "./support";

/**
 * Infrastructure causes a rerun can heal (boros#1450): the jobs ran and GitHub or the network failed under them. Jobs
 * that never ran (billing, no runner, not started) wait for the project's CI incident instead (FIX-97).
 */
const RERUNNABLE: ReadonlySet<InfraCause> = new Set<InfraCause>(["network", "setup", "runner_lost"]);

/** The reruns of `ci.infraReruns` when the settings cannot be read. */
const DEFAULT_INFRA_RERUNS = 3;

/** The longest wait before one infrastructure rerun. */
const MAX_INFRA_WAIT_MS = 15 * 60_000;

/**
 * A card's reruns of CI that failed on GitHub infrastructure (boros#1450), kept in kv so a restart goes on counting
 * and the board can say what the card waits for. `exhausted`: the reruns are spent and CI stayed red, so the merge
 * phase blocks the card with cause ci_infrastructure.
 */
export const InfraRerun = z.object({
  sha: z.string(),
  cause: z.string(),
  detail: z.string(),
  reruns: z.number().int().min(0),
  max: z.number().int().min(0),
  since: z.string(),
  exhausted: z.boolean().optional(),
});
export type InfraRerun = z.infer<typeof InfraRerun>;

export const infraRerunKey = (project: string, card: string): string => `ci.infra-rerun:${project}/${card}`;

/** The card's infrastructure reruns, or null when it has none (or the record cannot be read). */
export function infraRerunOf(db: Pick<Db, "kvGet">, project: string, card: string): InfraRerun | null {
  const raw = db.kvGet(infraRerunKey(project, card));
  if (!raw) return null;
  try {
    const parsed = InfraRerun.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Written by the heart: unreadable only if corrupted, and then counting from zero allows only `max` more reruns.
    return null;
  }
}

export function forgetInfraRerun(db: Pick<Db, "run">, project: string, card: string): void {
  db.run("DELETE FROM kv WHERE key = ?", infraRerunKey(project, card));
}

/** What the board says of a card waiting on its infrastructure reruns. */
export function infraRerunText(r: Pick<InfraRerun, "reruns" | "max">): string {
  return `CI failed on GitHub infrastructure, rerunning (${r.reruns}/${r.max})`;
}

/** Why a card whose infrastructure reruns are spent is blocked. */
export function infraBlockedText(r: InfraRerun): string {
  const tries = `${r.max} rerun${r.max === 1 ? "" : "s"}`;
  return `CI failed on GitHub infrastructure (${r.cause.replace("_", " ")}) on commit ${r.sha.slice(0, 12)} and stayed red after ${tries}; the code itself did not fail. ${r.detail}`;
}

/** The wait before the n-th infrastructure rerun (n from 1): three polls, doubled each time, at most 15 minutes. */
export function infraRerunWaitMs(n: number, pollMs: number): number {
  return Math.min(pollMs * 3 * 2 ** (Math.max(1, n) - 1), MAX_INFRA_WAIT_MS);
}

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
   * (ciWaits), when the card is a running card's run; everything else is the check state, as before. A running card's
   * CI red because GitHub or the network failed under its jobs (boros#1450) runs again here, up to `ci.infraReruns`
   * times with growing waits, so the merge phase opens no new session while CI stays red on the same commit; once
   * they are spent it ends as `cancelled` with the card's record marked exhausted (InfraRerun), which blocks it.
   */
  async watchCi(
    this: CardRunner,
    project: Project,
    card: Card,
    branch: string,
  ): Promise<"success" | "failure" | "cancelled" | "none"> {
    const now = (): number => (this.d.now?.() ?? new Date()).getTime();
    let deadline = now() + (this.d.checksTimeoutMs ?? 60 * 60_000);
    const poll = this.d.checksPollMs ?? 20_000;
    const key = `${project.slug}/${card.id}`;
    let runs = 1;
    // Right after a push GitHub takes a few seconds to register the new commit's check runs: "none" then means "not
    // yet", not "this repository has no CI". Only a "none" that lasts NO_CHECKS_POLLS polls is believed.
    let none = 0;
    /** Whether this wait wrote the card's infrastructure reruns: CI that ends otherwise forgets them. */
    let rerunning = false;
    const settled = <T extends string>(state: T): T => {
      if (rerunning) forgetInfraRerun(this.d.db, project.slug, card.id);
      return state;
    };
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
      if (state === "success" || state === "none") return settled(state);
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
        else if (v?.kind === "code" && v.timeouts && v.timeouts.length > 0) return settled("failure");
        else if (
          v?.kind === "infrastructure" &&
          !v.cancelled &&
          RERUNNABLE.has(v.cause) &&
          this.active.has(key)
        ) {
          // The project's CI health still counts it (one incident, one notification), but the card never waits on
          // the incident: waiting reopened its merge phase each time the incident closed (boros#1450).
          if (mayWait) react();
          const max = this.d.settings?.get().ci.infraReruns ?? DEFAULT_INFRA_RERUNS;
          const sha = v.sha ?? "";
          const before = infraRerunOf(this.d.db, project.slug, card.id);
          const same = before !== null && before.sha === sha;
          const done = same ? before.reruns : 0;
          const record: InfraRerun = {
            sha,
            cause: v.cause,
            detail: v.detail,
            reruns: Math.min(done + 1, max),
            max,
            since: same ? before.since : new Date(now()).toISOString(),
          };
          if (done >= max) {
            this.d.db.kvSet(
              infraRerunKey(project.slug, card.id),
              JSON.stringify({ ...record, reruns: done, exhausted: true }),
            );
            return "cancelled";
          }
          this.d.db.kvSet(infraRerunKey(project.slug, card.id), JSON.stringify(record));
          rerunning = true;
          await new Promise((r) => setTimeout(r, infraRerunWaitMs(record.reruns, poll)));
          runs++;
          await this.d.backend.rerunChecks(project, card, branch);
          // The rerun's own CI gets the whole checks timeout.
          deadline = now() + (this.d.checksTimeoutMs ?? 60 * 60_000);
        } else if (v?.kind === "infrastructure") {
          if (waits()) {
            this.ciWaits.add(key);
            return settled("cancelled");
          }
          // Cancelled CI runs again once per card and commit; the second cancellation is the fang's (FIX-254).
          if (v.cancelled && v.sha) {
            if (react() === "rerun" && runs < CI_RUNS) await again();
            else return settled("failure");
          } else if (runs < CI_RUNS) await again();
          else return settled("cancelled");
        } else if (v?.kind === "code" && waits()) {
          this.ciWaits.add(key);
          return settled("cancelled");
        } else if (state === "cancelled" && runs < CI_RUNS) await again();
        else return settled(state);
      }
      if (now() > deadline) return settled("failure");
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
      let held = false;
      while (holding() && !this.cancelledWhy(project, card)) {
        held = true;
        await new Promise((r) => setTimeout(r, this.d.checksPollMs ?? 20_000));
      }
      // The incident closed: CI runs again on a new state, so the card's loops start counting again (boros#1425).
      if (held) forgetLoop(this.d.db, project.slug, card.id);
    } finally {
      leave();
    }
  }
}
