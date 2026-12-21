import { createHash } from "node:crypto";
import { join, relative, resolve, sep } from "node:path";
import {
  BOROS_SLUG,
  type Card,
  type EventName,
  type Incident,
  type OpenSignal,
  type Project,
} from "@boros/shared";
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
import type { IncidentChange } from "../incidents";
import { formatClock } from "../notifications/format";
import { type Candidate, ProblemMatcher } from "../pipeline/duplicates";
import { environmentCode } from "../scheduler/environment";
import { effectiveRisk } from "../scheduler/risk";
import { HEART_PROBLEM_DETECTOR } from "./incidents";
import { MACHINE_PROBLEM_EVERY_MS } from "./support";

/** kv keys of the merged cards whose eval case is still to be made: a restart resumes them. */
const PENDING_CASE = "eval.problem.pending.";

/** Each heart's conversions run one at a time: a replay runs the project's checks twice. */
const conversions = new WeakMap<Heart, Promise<void>>();

/** A `heart.problem` cause the heart told about (FIX-224): how many times since, and when it last notified. */
interface Alert {
  at: number;
  since: Date;
  held: number;
}
const alerts = new WeakMap<Heart, Map<string, Alert>>();

/**
 * The burst watch of a heart that just updated (HEART-154, ADR 0076). A repeat held back from the alerts still
 * counts as a heart.problem sent, so the burst rollback keeps seeing five identical problems in its window.
 */
export const heldProblemWatch = new WeakMap<Heart, { seen(text: string, at: Date): void }>();

/** A problem's text without what varies between occurrences of one cause: its paths and its numbers. */
export function causeShape(text: string): string {
  return text.replace(/\S*\/\S+/g, "<path>").replace(/\d+/g, "#");
}

/**
 * The key of a heart problem's cause: its incident's and its filing's (`problem.filed.<key>`). Paths and numbers vary
 * between occurrences of one problem: the key ignores them.
 */
export function problemKey(where: string, message: string): string {
  return createHash("sha1")
    .update(`${where}|${causeShape(message)}`)
    .digest("hex")
    .slice(0, 16);
}

/** How much of an alert's body stays in front of its count of held repeats (`notify`). */
const COUNTED_BODY = 250;

/** The count `notify` appends to an alert that follows held repeats of its cause. */
const COUNT_SUFFIX = / \(\d+ times since \d\d:\d\d(?: UTC)?\)$/;

/**
 * Whether a stored `heart.problem` alert's body is of the same cause as `body`: the cause `notify` holds a repeat
 * by (FIX-224), so two problems in the same place, which share their alert's title, are told apart. An alert that
 * follows held repeats keeps only the start of its body before the count: a word that cut left unfinished is not
 * compared.
 */
export function sameAlertCause(stored: string, body: string): boolean {
  const shape = causeShape(body);
  if (causeShape(stored) === shape) return true;
  if (!COUNT_SUFFIX.test(stored)) return false;
  const start = stored.replace(COUNT_SUFFIX, "");
  const whole = start.length < COUNTED_BODY ? start : start.replace(/\S*$/, "");
  const cut = causeShape(whole);
  return start.length < COUNTED_BODY ? cut === shape : cut !== "" && shape.startsWith(cut);
}

/** Notifications and the problems the heart reports or files. */
export class HeartProblems {
  // ---------- notifications ----------

  notify(this: Heart, event: EventName, title: string, body: string, url?: string): void {
    // The same cause repeating is one alert with a count, not one per occurrence (FIX-224).
    if (event === "heart.problem") {
      const now = this.now();
      const seen = alerts.get(this) ?? new Map<string, Alert>();
      alerts.set(this, seen);
      for (const [k, a] of seen)
        if (now.getTime() - a.at >= MACHINE_PROBLEM_EVERY_MS && a.held === 0) seen.delete(k);
      const key = `${title}|${causeShape(body)}`;
      const last = seen.get(key);
      if (last && now.getTime() - last.at < MACHINE_PROBLEM_EVERY_MS) {
        last.held += 1;
        heldProblemWatch.get(this)?.seen(`${title}: ${body}`, now);
        return;
      }
      if (last?.held)
        body = `${body.slice(0, COUNTED_BODY)} (${last.held + 1} times since ${formatClock(last.since)})`;
      seen.set(key, { at: now.getTime(), since: now, held: 0 });
    }
    void this.notifier.emit(event, title, body, url).catch(() => {});
  }

  problem(this: Heart, e: unknown, where = "heart"): void {
    void this.reportProblem(e, where);
  }

  /**
   * A problem of the heart itself (boros#1070): one incident per cause (`HEART_PROBLEM_DETECTOR`), so a burst of the
   * same problem is one incident whose count rises. Its opening (or reopening) is told by one `heart.problem` alert,
   * the incident's own notification (`OWN_ALERTS`), held back when the same cause was told within the hour (FIX-224),
   * and then told by the incident consumer when that earlier alert of the same cause (`sameAlertCause`; another
   * cause's alert in the same place never counts) does not tell it; a repeat while it is open tells nothing, and its
   * later changes (resolved once quiet for `incidents.quietMinutes`) are the incident consumer's. A problem from a
   * source file of the repository the heart runs from is filed once as a FIX card on the incident's issue. Never
   * throws.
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
    const incident = this.raiseProblem(where, message);
    await this.fileProblem(e, where, message, incident).catch((err: unknown) =>
      this.d.log?.warn(
        `could not file a card for a heart problem: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  /**
   * Record one occurrence of a heart problem on its incident, and alert when that opened (or reopened) it. The
   * occurrence is raised and cleared in one pass, so the next one counts as the problem occurring again and the
   * incident resolves once none came for `incidents.quietMinutes`. A repeat feeds the burst watch of a heart that just
   * updated (ADR 0076) and, when the incident's issue is its FIX card, its hourly comment. When the incidents cannot
   * be written the problem is still told, as before them (FIX-224's alert). Returns the incident, null in that case.
   */
  raiseProblem(this: Heart, where: string, message: string): Incident | null {
    const title = `Problem in ${where}`;
    const body = message.slice(0, 300);
    const now = this.now();
    const at = now.toISOString();
    const key = problemKey(where, message);
    const signal: OpenSignal = {
      detector: HEART_PROBLEM_DETECTOR,
      key,
      project: BOROS_SLUG,
      card: null,
      severity: "warning",
      summary: `${where}: ${body}`,
      evidence: { events: [], facts: { title, body, where } },
      openedAt: at,
      seenAt: at,
    };
    let changes: IncidentChange[];
    try {
      changes = this.incidents.follow({ raised: [signal], cleared: [signal] }, []);
    } catch (err) {
      this.d.log?.warn(
        `could not record the incident of a heart problem in ${where}: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.notify("heart.problem", title, body);
      return null;
    }
    const change = changes.find(
      (c) => c.incident.detector === HEART_PROBLEM_DETECTOR && c.incident.key === key,
    );
    if (change?.to === "open") {
      this.notify("heart.problem", title, body);
      return change.incident;
    }
    heldProblemWatch.get(this)?.seen(`${title}: ${body}`, now);
    const incident = this.incidents
      .open()
      .find((i) => i.detector === HEART_PROBLEM_DETECTOR && i.key === key);
    if (!incident) return null;
    const issues = this.problemIssues();
    if (issues.cardOf(incident.id)) this.inBackground(issues.repeated(incident), `the issue of ${title}`);
    return incident;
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

  /** The project and repository the heart runs from, where its own problems are filed; null when none is registered. */
  problemHome(this: Heart): { project: Project; repo: Project["repos"][number] } | null {
    const root = resolve(this.d.paths.repo);
    const project = this.projects.list().find((p) => p.repos.some((r) => resolve(r.path) === root));
    const repo = project?.repos.find((r) => resolve(r.path) === root);
    return project && repo ? { project, repo } : null;
  }

  /**
   * File a heart problem once as a FIX card for the source file it came from (`problem.filed.<key>`, the key of its
   * incident), or join it to the open card of the same problem. The new card is the incident's own issue, through
   * the incidents service (`IncidentFollowUp.fixCard`), so the problem never has a second issue.
   */
  async fileProblem(
    this: Heart,
    e: unknown,
    where: string,
    message: string,
    incident: Incident | null = null,
  ): Promise<void> {
    const root = resolve(this.d.paths.repo);
    const home = this.problemHome();
    if (!home) return;
    const { project, repo } = home;
    const stack = e instanceof Error ? (e.stack ?? "") : "";
    const path = stack
      .split("\n")
      .map((l) => /((?:\/|[A-Za-z]:\\)[^():\s]+):\d+:\d+/.exec(l)?.[1])
      .find((f): f is string => !!f && f.startsWith(root + sep) && !f.includes("node_modules"));
    if (!path) return;
    const file = relative(root, path).split(sep).join("/");
    const key = `problem.filed.${problemKey(where, message)}`;
    if (this.d.db.kvGet(key)) return;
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
      if (this.d.db.kvGet(key)) return;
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
      // The card is its issue (boros#850): its title carries no `<ID> ` prefix.
      const fix: Card = {
        ...draft,
        risk: effectiveRisk(draft, project.slug, this.d.settings.get()),
        issueIdentity: true,
      };
      const card = incident
        ? await this.problemIssues().fixCard(incident, fix, {
            create: (c) => this.backend.createCard(project, c),
            update: (c) => this.backend.updateCard(project, c),
          })
        : await this.backend.createCard(project, fix);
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
