import { createHash } from "node:crypto";
import { join, relative, resolve, sep } from "node:path";
import { BOROS_SLUG, type Card, type EventName, type Incident, type Project } from "@boros/shared";
import {
  ConversionError,
  caseFromProblem,
  conversionComment,
  isHeartFailureCard,
  PROBLEM_TITLE,
} from "../evals/from-problems";
import type { ChecksRunner } from "../evals/run";
import { evalTempIn } from "../evals/temp";
import type { Heart } from "../heart";
import {
  githubIncidentIssues,
  type IncidentChange,
  IncidentFollowUp,
  type IncidentIssues,
} from "../incidents";
import { type Candidate, ProblemMatcher } from "../pipeline/duplicates";
import { environmentCode } from "../scheduler/environment";
import { effectiveRisk } from "../scheduler/risk";
import { MACHINE_PROBLEM_EVERY_MS } from "./support";

/** kv keys of the merged cards whose eval case is still to be made: a restart resumes them. */
const PENDING_CASE = "eval.problem.pending.";

/** Each heart's conversions run one at a time: a replay runs the project's checks twice. */
const conversions = new WeakMap<Heart, Promise<void>>();

/** The detector name of the heart's own problems, reported as incidents (HEART-158). */
export const HEART_PROBLEM = "heart.problem";

/** Each heart's incident follow-up: notifications, issues, comments, postmortems and digest items (HEART-158). */
const followUps = new WeakMap<Heart, IncidentFollowUp>();

/**
 * The burst watch of a heart that just updated (HEART-154, ADR 0076). A repeat held back from the alerts still
 * counts as a heart.problem sent, so the burst rollback keeps seeing five identical problems in its window.
 */
export const heldProblemWatch = new WeakMap<Heart, { seen(text: string, at: Date): void }>();

/** Notifications and the problems the heart reports or files. */
export class HeartProblems {
  // ---------- notifications ----------

  notify(this: Heart, event: EventName, title: string, body: string, url?: string): void {
    // A heart problem is an incident: a repeat of an open one raises its count and notifies nobody (HEART-158).
    if (event === "heart.problem") {
      this.heartProblem(title, body, url);
      return;
    }
    void this.notifier.emit(event, title, body, url).catch(() => {});
  }

  /**
   * File a problem of the heart through the incidents service, the one dedup of heart problems: the same cause (its
   * title and its text with paths and numbers left out) is one incident while it keeps occurring. It notifies when it
   * opens; a repeat only raises its count (and still feeds the burst watch of an update, ADR 0076). Never throws: if
   * the incidents cannot take it, the notification goes out as it is. Returns the incident, or null then.
   */
  heartProblem(this: Heart, title: string, body: string, url?: string): Incident | null {
    const now = this.now();
    try {
      const shape = `${title}|${body.replace(/\S*\/\S+/g, "<path>").replace(/\d+/g, "#")}`;
      const reported = this.incidents.report({
        detector: HEART_PROBLEM,
        key: createHash("sha1").update(shape).digest("hex").slice(0, 16),
        project: "",
        card: null,
        severity: "warning",
        summary: `${title}: ${body}`.replace(/\s+/g, " ").slice(0, 300),
        evidence: { events: [], facts: { title, body: body.slice(0, 300), url: url ?? null } },
      });
      if (reported.change) this.followIncident(reported.change);
      else {
        heldProblemWatch.get(this)?.seen(`${title}: ${body}`, now);
        this.followRepeat(reported.incident);
      }
      return reported.incident;
    } catch (e) {
      this.d.log?.warn(
        `could not record a heart problem as an incident: ${e instanceof Error ? e.message : String(e)}`,
      );
      void this.notifier.emit("heart.problem", title, body, url).catch(() => {});
      return null;
    }
  }

  /** What follows incidents: built once per heart. */
  incidentFollowUp(this: Heart): IncidentFollowUp {
    const known = followUps.get(this);
    if (known) return known;
    const followUp = new IncidentFollowUp({
      db: this.d.db,
      now: () => this.now(),
      notify: (title, body, url, level) =>
        void this.notifier.emit("heart.problem", title, body, url, { level }).catch(() => {}),
      issues: () => this.incidentIssues(),
      repoOf: (slug) => {
        if (slug === "") return this.borosRepo()?.repo.github ?? null;
        return this.projects.list().find((p) => p.slug === slug)?.repos[0]?.github ?? null;
      },
      digest: (incident, item) =>
        this.digest.recordIncident(incident.project || (this.borosRepo()?.project.slug ?? BOROS_SLUG), {
          id: incident.id,
          ...item,
        }),
      warn: (line) => this.d.log?.warn(line),
    });
    followUps.set(this, followUp);
    return followUp;
  }

  /** Where incident issues live: GitHub when the heart has it; tests replace it. Null: incidents have no issue. */
  incidentIssues(this: Heart): IncidentIssues | null {
    const github = this.d.github;
    return github ? githubIncidentIssues(github) : null;
  }

  /** An incident changed state: its notification now, its issue and digest item in the background. */
  followIncident(this: Heart, change: IncidentChange): void {
    this.followInBackground(this.incidentFollowUp().changed(change));
  }

  /** An open incident occurred again: at most one comment an hour on its issue, no notification. */
  followRepeat(this: Heart, incident: Incident): void {
    this.followInBackground(this.incidentFollowUp().repeated(incident));
  }

  followInBackground(this: Heart, work: Promise<void>): void {
    const run: Promise<void> = work
      .catch((e: unknown) =>
        this.d.log?.warn(`incident follow-up failed: ${e instanceof Error ? e.message : String(e)}`),
      )
      .finally(() => this.continuing.delete(run));
    this.continuing.add(run);
  }

  /** boros's own project and repository: the one this heart runs from. */
  borosRepo(this: Heart): { project: Project; repo: Project["repos"][number] } | null {
    const root = resolve(this.d.paths.repo);
    for (const project of this.projects.list()) {
      const repo = project.repos.find((r) => resolve(r.path) === root);
      if (repo) return { project, repo };
    }
    return null;
  }

  problem(this: Heart, e: unknown, where = "heart"): void {
    void this.reportProblem(e, where);
  }

  /**
   * A problem of the heart itself: notified, and filed once as a FIX card in boros's own project for the source file
   * it came from, so it gets fixed without anyone watching. Never throws.
   */
  async reportProblem(this: Heart, e: unknown, where = "heart"): Promise<void> {
    const message = e instanceof Error ? e.message : String(e);
    // Offline is no problem of boros (FIX-77): one notification for the whole outage, none per failed call.
    if ((await this.connectivity.failed(e)) === "offline") {
      this.d.log?.warn(`offline: ${where}: ${message}`);
      return;
    }
    const code = environmentCode(e);
    if (code) {
      this.machineProblem(code, where, message);
      return;
    }
    const incident = this.heartProblem(`Problem in ${where}`, message.slice(0, 300));
    await this.fileProblem(e, where, message, incident).catch((err: unknown) =>
      this.d.log?.warn(
        `could not file a card for a heart problem: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  /**
   * The machine or the network failed (principle 7): a warning, never a FIX card, at most once per code per hour so
   * a full disk does not notify on every write. Logged every time.
   */
  machineProblem(
    this: Heart,
    code: string,
    where: string,
    message: string,
    event: "machine.problem" | "disk.low" = "machine.problem",
  ): void {
    this.d.log?.warn(`machine problem in ${where} (${code}): ${message}`);
    const key = `${event}.${code}`;
    const last = Date.parse(this.d.db.kvGet(key) ?? "");
    const now = this.now();
    if (Number.isFinite(last) && now.getTime() - last < MACHINE_PROBLEM_EVERY_MS) return;
    this.d.db.kvSet(key, now.toISOString());
    this.notify(event, `Machine problem in ${where}: ${code}`, message.slice(0, 300));
  }

  /**
   * File a heart problem as a FIX card, once per cause. When its incident has an issue, that issue becomes the card
   * (HEART-158): the card's block is written onto it, and no second issue is created for the problem.
   */
  async fileProblem(
    this: Heart,
    e: unknown,
    where: string,
    message: string,
    incident: Incident | null = null,
  ): Promise<void> {
    const root = resolve(this.d.paths.repo);
    const own = this.borosRepo();
    if (!own) return;
    const { project, repo } = own;
    const stack = e instanceof Error ? (e.stack ?? "") : "";
    const path = stack
      .split("\n")
      .map((l) => /((?:\/|[A-Za-z]:\\)[^():\s]+):\d+:\d+/.exec(l)?.[1])
      .find((f): f is string => !!f && f.startsWith(root + sep) && !f.includes("node_modules"));
    if (!path) return;
    const file = relative(root, path).split(sep).join("/");
    // Paths and numbers vary between occurrences of one problem: the key ignores them. The incident's dedup key is
    // the one identity of a heart problem (HEART-158); the older shape key still holds what was filed before it.
    const shape = `${where}|${message.replace(/\S*\/\S+/g, "<path>").replace(/\d+/g, "#")}`;
    const before = `problem.filed.${createHash("sha1").update(shape).digest("hex").slice(0, 16)}`;
    const key = incident ? `problem.filed.${incident.key}` : before;
    if (this.d.db.kvGet(key) || this.d.db.kvGet(before)) return;
    const title = `${PROBLEM_TITLE}${where}: ${message.replace(/\s+/g, " ").slice(0, 80)}`;
    const candidate: Candidate = { title, paths: [file], evidence: message.slice(0, 300) };
    const matcher = new ProblemMatcher(this.judge);
    // The judge is asked before filing, so that other problems do not wait for it (HEART-109).
    await matcher.match(
      project,
      candidate,
      this.trackedProblems(project, await this.backend.listCards(project)),
    );
    await this.filing(project, async () => {
      if (this.d.db.kvGet(key) || this.d.db.kvGet(before)) return;
      const all = await this.backend.listCards(project);
      const { same, related } = await matcher.match(project, candidate, this.trackedProblems(project, all));
      // A bug does not wait for a sweep: it becomes a card, and the sweep item that recorded it ends.
      const promote = same !== undefined && this.waitingItem(project, same);
      if (same && !promote) {
        await this.joinProblem(project, same, "the heart", `${where}: ${message.slice(0, 300)}`);
        this.d.db.kvSet(key, same.ref);
        this.noteForHead(project.slug, `A problem of the heart joined ${same.ref}: ${title}.`);
        return;
      }
      const [id = ""] = this.cardIds.assign(
        project.slug,
        all.map((c) => c.id),
        ["FIX-?"],
      );
      const draft: Card = {
        id,
        title,
        project: project.slug,
        repo: repo.name,
        type: "fix",
        risk: "low",
        status: "ready",
        version: "v1",
        priorityCritical: false,
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: [file],
        tokenBudget: 100_000,
        acceptance: [
          `The heart no longer reports this problem in ${where}: ${message.slice(0, 300)}`,
          "A test reproduces the problem and passes after the fix.",
          "The project's checks pass.",
        ],
        references: [],
        createdAt: this.now().toISOString(),
      };
      const fix = { ...draft, risk: effectiveRisk(draft, project.slug, this.d.settings.get()) };
      const card = await this.fixCard(project, fix, incident);
      this.d.db.kvSet(key, card.id);
      await this.backend
        .comment(
          project,
          card,
          `### Found by the heart\n\n${where}: ${message}\n\n\`\`\`\n${stack.split("\n").slice(0, 12).join("\n")}\n\`\`\``,
        )
        .catch(() => {});
      if (same?.kind === "sweep")
        this.sweep.close(project.slug, same.item, "promoted", `${card.id} fixes it`);
      const link = same ?? related;
      if (link) await this.relateCard(project, card, link);
      this.noteForHead(project.slug, `A problem of the heart became ${card.id}: ${title}.`);
    });
  }

  /**
   * The FIX card of a problem: the incident's own issue when it has one, which the card's block is written onto;
   * otherwise a new card. The incident's issue is never left beside a second issue for the same problem.
   */
  async fixCard(this: Heart, project: Project, fix: Card, incident: Incident | null): Promise<Card> {
    const issues = incident ? this.incidentIssues() : null;
    const issue = incident && issues ? await this.incidentFollowUp().issueOf(incident) : null;
    if (!incident || !issues || !issue) return this.backend.createCard(project, fix);
    const card: Card = { ...fix, issue: { number: issue.number, url: issue.url } };
    await issues.becomeCard(issue, card);
    // Its board fields, and the heart's cache: the backend now finds the card on the incident's issue.
    await this.backend.updateCard(project, card);
    this.incidentFollowUp().becameCard(incident.id, card.id);
    return card;
  }

  // ---------- eval cases of the heart's own failures (ADR 0034) ----------

  /** A card's merge was recorded: when the heart filed it for a failure of its own, it becomes an eval case. */
  queueProblemCase(this: Heart, project: Project, card: Card): void {
    try {
      if (!isHeartFailureCard(this.d.db, card)) return;
      this.d.db.kvSet(`${PENDING_CASE}${project.slug}/${card.id}`, this.now().toISOString());
      this.startProblemCase(project, card);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.log?.warn(`eval case of ${card.id} failed at step "queueing the conversion": ${why}`);
    }
  }

  /** The conversions a restart cut short, or never started. */
  resumeProblemCases(this: Heart): void {
    const pending = this.d.db.all<{ key: string }>("SELECT key FROM kv WHERE key LIKE ?", `${PENDING_CASE}%`);
    for (const { key } of pending) {
      const [slug = "", id = ""] = key.slice(PENDING_CASE.length).split("/");
      const project = this.projects.list().find((p) => p.slug === slug);
      const card = this.cachedCard(slug, id);
      if (project && card) this.startProblemCase(project, card);
    }
  }

  /** In the background, after the conversions already under way: the merge never waits for it. */
  startProblemCase(this: Heart, project: Project, card: Card): void {
    const run: Promise<void> = (conversions.get(this) ?? Promise.resolve())
      .then(() => this.convertProblemCard(project, card))
      .finally(() => this.continuing.delete(run));
    conversions.set(this, run);
    this.continuing.add(run);
  }

  /** How a replay runs the project's checks: sandboxed with sandbox-exec when undefined (tests replace it). */
  problemChecks(this: Heart): ChecksRunner | undefined {
    return undefined;
  }

  /** Make the card's case and say on its issue what came of it. Never throws. */
  async convertProblemCard(this: Heart, project: Project, card: Card): Promise<void> {
    try {
      const result = await caseFromProblem(
        {
          project,
          settings: this.d.settings.get(),
          storesDir: this.d.paths.stores,
          workDir: join(evalTempIn(this.d.paths.home), `problem-${project.slug}-${card.id}`),
          hiddenDirs: [this.d.paths.worktrees],
          brainVersion: this.instructions.version(),
          checks: this.problemChecks(),
        },
        card,
      );
      await this.backend.comment(project, card, conversionComment(result)).catch((e: unknown) => {
        const why = e instanceof Error ? e.message : String(e);
        this.d.log?.warn(`eval case of ${card.id} failed at step "commenting on the card": ${why}`);
      });
    } catch (e) {
      const step = e instanceof ConversionError ? e.step : "preparing the conversion";
      const why = e instanceof Error ? e.message : String(e);
      this.d.log?.warn(`eval case of ${card.id} failed at step "${step}": ${why}`);
    }
    this.d.db.run("DELETE FROM kv WHERE key = ?", `${PENDING_CASE}${project.slug}/${card.id}`);
  }
}
