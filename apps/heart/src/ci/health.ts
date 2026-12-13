import type { Card, Project, RepoRef } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import { CiRecord, failedConclusion } from "../pipeline/ci-record";
import { type CiInspection, type CiVerdict, classify, ranSince } from "./classify";

/**
 * The health of a project's CI (FIX-97). CI that did not run is not a failed card: an infrastructure failure opens one
 * incident (one notification naming the cause and the user's action) and the cards wait instead of blocking. The same
 * infrastructure failure or failing test on 2+ cards within 30 minutes is systemic: merges and CI-bound starts pause,
 * while cards keep coding up to their pull request. When jobs start again the incident closes by itself, the waiting
 * pull requests run CI again and the cards blocked by the infrastructure resume. A red main is main's own incident
 * (ci/main-health.ts, FIX-110): critical fix first, then a revert of the culprit merge.
 */

/** Failures on this many distinct cards within the window are systemic. */
export const SYSTEMIC_CARDS = 2;
export const SYSTEMIC_WINDOW_MS = 30 * 60_000;
/** How often the heart's tick looks at a project's default branch and at an open incident. */
export const PROBE_EVERY_MS = 5 * 60_000;
const SETTLED_KEPT_MS = 24 * 60 * 60_000;
/**
 * Cancelled CI that is not a timeout (never ran a step, or superseded) runs once per card and commit (FIX-254), and no
 * card gets more than this many such re-runs over all its commits: a card whose every push is cancelled has a reason
 * of its own, and re-running each new commit would never end.
 */
export const MAX_CANCELLED_RERUNS = 2;

export const IncidentKind = z.enum(["infrastructure", "failing_test"]);
export type IncidentKind = z.infer<typeof IncidentKind>;

export const CiIncident = z.object({
  project: z.string(),
  kind: IncidentKind,
  signature: z.string(),
  title: z.string(),
  detail: z.string(),
  action: z.string(),
  openedAt: z.string(),
  lastSeen: z.string(),
  /** Merges and CI-bound starts pause. */
  systemic: z.boolean(),
  cards: z.array(z.string()),
  repo: z.string().nullable(),
});
export type CiIncident = z.infer<typeof CiIncident>;

const Occurrence = z.object({
  card: z.string(),
  signature: z.string(),
  at: z.string(),
  run: z.string().nullable(),
  /** Counted by an incident that already closed: a later report of the same run counts no more. */
  settled: z.boolean(),
});
type Occurrence = z.infer<typeof Occurrence>;

export interface CiHealthDeps {
  db: Db;
  now: () => Date;
  /** One notification per incident, when it opens. */
  notify: (event: "machine.problem", title: string, body: string, url?: string) => void;
  /** One commit's (or branch's) CI as GitHub records it; null when the backend cannot tell. */
  inspect: (repo: RepoRef, ref: string) => Promise<CiInspection | null>;
  /** Run a waiting pull request's CI again. */
  rerun: (project: Project, card: Card, branch: string) => Promise<void>;
  /** Run a repository ref's failed jobs again (the default branch, when no pull request waits); absent: never. */
  rerunRef?: (project: Project, repo: RepoRef, ref: string) => Promise<void>;
  defaultBranch: (repo: RepoRef) => Promise<string>;
  /**
   * Cards that never wait for a CI incident: the critical fix of a red main (FIX-110), which other cards wait on.
   * Absent: none.
   */
  exempt?: (project: string, card: string) => boolean;
  /** Cards blocked by an infrastructure cause resume (their automatic retry is due now). */
  resumeBlocked: (project: string) => void;
  log?: (message: string) => void;
  probeEveryMs?: number;
}

/** What a card does about its red CI: wait for the incident to close, or fail as before. */
export type CiReaction = "wait" | "fail" | "rerun";

interface Waiter {
  project: Project;
  card: Card;
  branch: string;
}

export class CiHealth {
  private readonly waiters = new Map<string, Waiter>();
  private readonly probed = new Map<string, number>();

  constructor(private readonly d: CiHealthDeps) {}

  /** The open incident of a project, if any. */
  incident(project: string): CiIncident | null {
    const raw = this.d.db.kvGet(incidentKey(project));
    if (!raw) return null;
    try {
      const parsed = CiIncident.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      // Written by the heart: unreadable only if corrupted, and then no incident is safer than a stuck pause.
      return null;
    }
  }

  /** Whether merges and CI-bound starts of the project wait (an exempt card's own merge never does). */
  paused(project: string, cardId?: string): boolean {
    const i = this.incident(project);
    return i?.systemic === true && (cardId === undefined || !this.exempt(project, cardId));
  }

  /** Whether a card whose CI did not pass waits for the project's incident to close. */
  blocking(project: string, cardId: string): boolean {
    return this.incident(project) !== null && !this.exempt(project, cardId);
  }

  private exempt(project: string, cardId: string): boolean {
    return this.d.exempt?.(project, cardId) ?? false;
  }

  /** When the project's last incident closed by recovery: CI that ran before then is stale and runs again. */
  recoveredAt(project: string): number | null {
    const at = Date.parse(this.d.db.kvGet(recoveredKey(project)) ?? "");
    return Number.isFinite(at) ? at : null;
  }

  /**
   * Whether cancelled CI of a card's commit may run once more (FIX-254; report() answers it): the first cancellation of a commit may, a
   * second one of the same commit never, and a card is allowed MAX_CANCELLED_RERUNS in all. Claimed once, then spent.
   */
  private claimCancelledRerun(project: string, card: string, sha: string): boolean {
    const key = rerunsKey(project, card);
    let shas: string[] = [];
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(this.d.db.kvGet(key) ?? "[]"));
      shas = parsed.success ? parsed.data : [];
    } catch {
      // Corrupted: counting from zero only allows one more re-run.
    }
    if (shas.includes(sha) || shas.length >= MAX_CANCELLED_RERUNS) return false;
    this.d.db.kvSet(key, JSON.stringify([...shas, sha]));
    return true;
  }

  /**
   * Classify a card's CI on its branch. `none` when GitHub cannot tell (logged): the check state alone decides then,
   * as before CI was classified.
   */
  async inspectCard(project: Project, card: Card, branch: string): Promise<CiVerdict> {
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) return { kind: "none" };
    try {
      const inspection = await this.d.inspect(repo, branch);
      this.recordFailed(project, card, branch, inspection);
      return classify(inspection);
    } catch (e) {
      this.d.log?.(`classifying CI of ${card.id} failed: ${e instanceof Error ? e.message : String(e)}`);
      return { kind: "none" };
    }
  }

  /**
   * Keep the failed jobs of a card's pull request CI in the CI record (FIX-139), with the tests GitHub's annotations
   * name: every red CI the heart reads is recorded, also one it then re-runs or waits on. Only failures: a job's
   * success is the runner's to record, since it is what finds a test flaky and quarantines it.
   */
  private recordFailed(project: Project, card: Card, branch: string, inspection: CiInspection | null): void {
    if (!inspection?.sha) return;
    const sha = inspection.sha;
    const failed = inspection.jobs.flatMap((j) =>
      j.id !== undefined && j.status === "completed" && j.steps > 0 && failedConclusion(j.conclusion)
        ? [
            {
              runId: j.id,
              job: j.name,
              sha,
              conclusion: j.conclusion ?? "failure",
              failedTests: j.failures,
            },
          ]
        : [],
    );
    if (failed.length > 0)
      new CiRecord(this.d.db, this.d.now).record(project.slug, card.repo, card.id, branch, failed);
  }

  /**
   * A card's CI did not pass. "wait" only when blocking() holds the card, so a waiting card always sleeps until the
   * incident closes; an exempt card fails instead. Infrastructure otherwise waits (one incident, one notification); a
   * code failure waits when the same test failed on another card within the window, and fails the card otherwise.
   */
  report(project: Project, card: Card, verdict: CiVerdict): CiReaction {
    if (verdict.kind !== "infrastructure" && verdict.kind !== "code") return "fail";
    // Cancelled jobs are no incident (FIX-250): the gate runs them again, and only when they stay red does it end.
    // The first cancellation of a commit runs again ("rerun"); a second one is the fang's ("fail", FIX-254).
    if (verdict.kind === "infrastructure" && verdict.cancelled)
      return verdict.sha && this.claimCancelledRerun(project.slug, card.id, verdict.sha) ? "rerun" : "fail";
    const slug = project.slug;
    const now = this.d.now();
    const open = this.incident(slug);
    // An exempt card never waits (blocking() is false for it, so a wait would retry its merge at once, forever): its
    // red CI fails it like any card, bounded by its CI runs and its retries.
    if (this.exempt(slug, card.id)) return "fail";
    const counted = this.count(slug, card.id, verdict.signature, verdict.startedAt, now);
    if (counted === null) return "fail";
    const systemic = counted >= SYSTEMIC_CARDS;
    if (open && open.signature === verdict.signature) {
      const joined = this.join({ ...open, systemic: open.systemic || systemic }, card.id, now);
      return joined;
    }
    if (verdict.kind === "code" && !systemic) return "fail";
    if (open && open.kind !== "failing_test") {
      // Another problem is already open: the card waits with it, and the first notification stands.
      return this.join(open, card.id, now);
    }
    const incident: CiIncident =
      verdict.kind === "infrastructure"
        ? {
            project: slug,
            kind: "infrastructure",
            signature: verdict.signature,
            title: `CI did not run for ${slug}: ${verdict.cause.replace("_", " ")}`,
            detail: verdict.detail,
            action: verdict.action,
            openedAt: now.toISOString(),
            lastSeen: now.toISOString(),
            systemic,
            cards: [card.id],
            repo: card.repo,
          }
        : {
            project: slug,
            kind: "failing_test",
            signature: verdict.signature,
            title: `The same CI failure on ${counted} cards of ${slug}`,
            detail: `Failing: ${verdict.failing.join(", ").slice(0, 500)}`,
            action:
              "boros paused merges: the cards wait with their pull requests. If the default branch is red too, its critical fix runs first. Nothing to do unless it stays.",
            openedAt: now.toISOString(),
            lastSeen: now.toISOString(),
            systemic: true,
            cards: [card.id],
            repo: card.repo,
          };
    this.open(incident);
    return "wait";
  }

  /** Save a new incident and tell the user, once. */
  private open(incident: CiIncident): void {
    this.save(incident);
    this.d.notify(
      "machine.problem",
      incident.title,
      `${incident.detail}\n\nWhat to do: ${incident.action}`,
      `/p/${incident.project}`,
    );
  }

  /** A card waits for its project's incident; returns what ends the wait. Waiting cards hold no agent slot. */
  wait(project: Project, card: Card, branch: string): () => void {
    const key = `${project.slug}/${card.id}`;
    this.waiters.set(key, { project, card, branch });
    return () => {
      if (this.waiters.get(key)?.branch === branch) this.waiters.delete(key);
    };
  }

  /** Whether a running card (project/card) only waits for a CI incident. */
  waiting(key: string): boolean {
    return this.waiters.has(key);
  }

  /**
   * Look at the projects' default branches and open incidents, at most once per PROBE_EVERY_MS each: jobs that did not
   * run on the default branch open an infrastructure incident; jobs that run again close one; a failing-test incident
   * with no new occurrence for the window ends. Code failures on the default branch are main's health (FIX-110).
   */
  async probe(projects: Project[]): Promise<void> {
    const now = this.d.now().getTime();
    const every = this.d.probeEveryMs ?? PROBE_EVERY_MS;
    for (const project of projects) {
      const last = this.probed.get(project.slug);
      if (last !== undefined && now - last < every) continue;
      this.probed.set(project.slug, now);
      await this.probeProject(project).catch((e: unknown) =>
        this.d.log?.(`CI probe of ${project.slug} failed: ${e instanceof Error ? e.message : String(e)}`),
      );
    }
  }

  private async probeProject(project: Project): Promise<void> {
    for (const repo of project.repos) {
      const branch = await this.d.defaultBranch(repo);
      const inspection = await this.d.inspect(repo, branch);
      const verdict = classify(inspection);
      const open = this.incident(project.slug);
      if (open?.kind === "infrastructure" && ranSince(inspection, open.openedAt))
        await this.close(project, "jobs run again on the default branch", true);
      else if (verdict.kind === "infrastructure" && open === null)
        this.open({
          project: project.slug,
          kind: "infrastructure",
          signature: verdict.signature,
          title: `CI did not run for ${project.slug}: ${verdict.cause.replace("_", " ")}`,
          detail: `${branch} of ${repo.github}: ${verdict.detail}`,
          action: verdict.action,
          openedAt: this.d.now().toISOString(),
          lastSeen: this.d.now().toISOString(),
          systemic: false,
          cards: [],
          repo: repo.name,
        });
    }
    const open = this.incident(project.slug);
    if (open?.kind === "infrastructure") await this.probeCanary(project, open);
    else if (
      open?.kind === "failing_test" &&
      this.d.now().getTime() - Date.parse(open.lastSeen) > SYSTEMIC_WINDOW_MS
    )
      await this.close(project, "no new occurrence of the failure", false);
  }

  /** A waiting pull request tells whether jobs start again; still not, its CI is asked to run again. */
  private async probeCanary(project: Project, open: CiIncident): Promise<void> {
    const canary = [...this.waiters.values()].find((w) => w.project.slug === project.slug);
    if (!canary) return await this.probeDefaultBranch(project, open);
    const repo = project.repos.find((r) => r.name === canary.card.repo);
    if (!repo) return;
    const inspection = await this.d.inspect(repo, canary.branch);
    if (ranSince(inspection, open.openedAt)) {
      await this.close(project, `jobs run again on ${canary.card.id}`, true);
      return;
    }
    if (classify(inspection).kind === "infrastructure")
      await this.d.rerun(project, canary.card, canary.branch).catch((e: unknown) =>
        // Logged every time, so a rerun that can never succeed (auth, permissions) is visible; the next probe asks again.
        this.d.log?.(
          `re-running CI of ${canary.card.id} to probe the ${project.slug} incident failed: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /** No pull request waits: the default branch's CI where jobs did not run is asked to run again instead. */
  private async probeDefaultBranch(project: Project, open: CiIncident): Promise<void> {
    const repo = project.repos.find((r) => r.name === open.repo) ?? project.repos[0];
    const rerun = this.d.rerunRef;
    if (!repo || !rerun) return;
    const branch = await this.d.defaultBranch(repo);
    if (classify(await this.d.inspect(repo, branch)).kind !== "infrastructure") return;
    await rerun(project, repo, branch).catch((e: unknown) =>
      this.d.log?.(
        `re-running CI of ${branch} to probe the ${project.slug} incident failed: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
  }

  /**
   * Close the project's incident. `recovered`: CI works again, so the waiting pull requests run CI again and the cards
   * blocked by the infrastructure resume; otherwise the cards that waited fail as they would have.
   */
  async close(project: Project, why: string, recovered: boolean): Promise<void> {
    const open = this.incident(project.slug);
    if (!open) return;
    this.d.db.run("DELETE FROM kv WHERE key = ?", incidentKey(project.slug));
    this.settle(project.slug);
    this.d.log?.(`CI incident of ${project.slug} closed (${open.kind}): ${why}`);
    if (!recovered) return;
    this.d.db.kvSet(recoveredKey(project.slug), this.d.now().toISOString());
    for (const w of [...this.waiters.values()].filter((x) => x.project.slug === project.slug))
      await this.d
        .rerun(w.project, w.card, w.branch)
        .catch((e: unknown) =>
          this.d.log?.(`re-running CI of ${w.card.id} failed: ${e instanceof Error ? e.message : String(e)}`),
        );
    this.d.resumeBlocked(project.slug);
  }

  private join(open: CiIncident, cardId: string, now: Date): CiReaction {
    this.save({
      ...open,
      lastSeen: now.toISOString(),
      cards: open.cards.includes(cardId) ? open.cards : [...open.cards, cardId],
    });
    return "wait";
  }

  /**
   * Count the occurrence and return on how many distinct cards the signature was seen within the window; null when
   * this very run was already settled by an incident that closed.
   */
  private count(
    project: string,
    card: string,
    signature: string,
    run: string | null,
    now: Date,
  ): number | null {
    // Settled runs are remembered for a day: a card that waited may report its old run long after the window.
    const age = (o: Occurrence) => now.getTime() - Date.parse(o.at);
    const all = this.occurrences(project).filter((o) =>
      o.settled ? age(o) < SETTLED_KEPT_MS : age(o) <= SYSTEMIC_WINDOW_MS,
    );
    const same = all.find((o) => o.card === card && o.signature === signature && o.run === run);
    if (same?.settled) return null;
    if (!same) all.push({ card, signature, at: now.toISOString(), run, settled: false });
    this.d.db.kvSet(failuresKey(project), JSON.stringify(all));
    return new Set(all.filter((o) => o.signature === signature && !o.settled).map((o) => o.card)).size;
  }

  private settle(project: string): void {
    const all = this.occurrences(project).map((o) => ({ ...o, settled: true }));
    this.d.db.kvSet(failuresKey(project), JSON.stringify(all));
  }

  private occurrences(project: string): Occurrence[] {
    try {
      const parsed = z.array(Occurrence).safeParse(JSON.parse(this.d.db.kvGet(failuresKey(project)) ?? "[]"));
      return parsed.success ? parsed.data : [];
    } catch {
      // Corrupted: counting from zero only delays a pause.
      return [];
    }
  }

  private save(incident: CiIncident): void {
    this.d.db.kvSet(incidentKey(incident.project), JSON.stringify(incident));
  }
}

const incidentKey = (project: string) => `ci.incident.${project}`;
const failuresKey = (project: string) => `ci.failures.${project}`;
const rerunsKey = (project: string, card: string) => `ci.reruns.${project}.${card}`;
const recoveredKey = (project: string) => `ci.recovered.${project}`;
