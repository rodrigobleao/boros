import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Card, CardStatus, ConnectivityState, EventName, HealthReport, Project } from "@boros/shared";
import { clock } from "../connectivity/connectivity";
import { Git } from "../git";
import type { Heart } from "../heart";
import { type CheckpointReason, checkpointReasonText } from "../pipeline/resume";
import { CRASH_REASON } from "../pipeline/runner/resume";
import { worktreeFolder } from "../provisioning/worktrees";
import { healthReport } from "../server/health";
import type { Reattached } from "../sessions/manager";
import { parseFangReport } from "../sessions/protocol";
import { outboxRoundTrip, probeBoot, requestRollback } from "../update/boot-probe";
import { BURST_WINDOW_MS, ProblemBurst } from "../update/boot-probe-burst";
import { moveRestartsSessions } from "../update/supervisor-change";
import { clearDeploy, deployRecord, HEALTHY_AFTER_MS, recordBlocked } from "../update/updater";
import { heldProblemWatch } from "./problems";
import { checkReleaseLag } from "./release-lag";
import { afterRollback, watchCulprits } from "./self-update-culprit";
import {
  DRAIN_TURN_MS,
  isAdoptCard,
  isLessonsCard,
  isRescueCard,
  JANITOR_EVERY_MS,
  RESUME_KEY,
} from "./support";
import { tickSteps } from "./tick-step";
import { stopWatchdogIncidents, watchWatchdogIncidents } from "./watchdog-incidents";

/** Set per project once the one-off scope refresh of FIX-107 ran. */
export const SCOPE_REFRESH_ONCE = "scope-refresh.once";
/** The kv mark, per project, that its open issues no longer carry the old `<ID> ` title prefix (boros#850). */
export const TITLE_RENAME_ONCE = "issue-title-rename.once";

/** How long a restart waits for the fang turns it aborts to end before it checkpoints their cards anyway. */
const ABORT_WAIT_MS = 30_000;

/** Statuses of a card whose run is over: it never resumes, so its checkpoint is cleared (HEART-22). */
const ENDED: ReadonlySet<CardStatus> = new Set<CardStatus>(["done", "cancelled", "blocked"]);
/** The cards the one-off refreshes: every planned card nobody works on. */
const PLANNED: ReadonlySet<CardStatus> = new Set<CardStatus>(["backlog", "ready"]);

/** The event consumer that watches heart.problem after a self-update (HEART-154). */
const PROBLEM_CONSUMER = "boot-probe.problems";
/** How often the heart looks whether it lags behind the newest release (HEART-159). */
const RELEASE_LAG_CHECK_MS = 5 * 60_000;
/** Each started heart's release lag timer. */
const releaseLagTimers = new WeakMap<Heart, NodeJS.Timeout>();
/** Hearts whose problems are watched already: a consumer is registered once. */
const watchedProblems = new WeakSet<Heart>();

/** How long the boot after a self-update is watched (tests shorten it). */
export interface BootTiming {
  /** The least time before the update counts as healthy. */
  healthyAfterMs?: number;
  /** How long after the boot identical problems count as a burst. */
  burstWindowMs?: number;
  burstSize?: number;
  /** The wait between two boot probes. */
  probeRetryMs?: number;
}

/** Starting, recovering after a restart, stopping and draining the heart. */
export class HeartLifecycle {
  cardSessionProject(this: Heart, sessionId: string): string | null {
    const info = this.sessions.get(sessionId);
    return info && (info.kind === "fang" || info.kind === "chew") ? info.project : null;
  }

  /**
   * A fang that waits for the user on the irreversible final step of a one-way door is time sensitive (ADR 0026):
   * the runner's escalation of such a question is sent as card.one_way_door instead of card.needs_decision.
   */
  fangEvent(this: Heart, event: EventName, url?: string): EventName {
    if (event !== "card.needs_decision" || !url) return event;
    const match = /^\/p\/([^/]+)\/fang\/([^/]+)$/.exec(url);
    const fang = match ? this.runner.fangOf(match[1] ?? "", match[2] ?? "") : null;
    if (!fang) return event;
    const last = this.sessions
      .messages(fang)
      .filter((m) => m.role === "assistant")
      .at(-1);
    const report = last ? parseFangReport(last.text) : null;
    return report?.status === "needs_decision" && report.irreversible ? "card.one_way_door" : event;
  }

  // ---------- lifecycle ----------

  start(this: Heart, tickMs = 5_000): void {
    this.tickMs = tickMs;
    const started = { version: null };
    this.startedAs = started;
    // The version is read from git at boot: the event follows as soon as it is known.
    void this.build.then(({ version }) => {
      if (this.startedAs === started) this.recordStarted(version);
    });
    // A heart that boots during an outage keeps probing until the connection returns.
    this.connectivity.start();
    this.updater.watchConnection(() => this.connectivity.isOffline());
    // The stuck-update alert names the tick step in progress (FIX-240).
    this.updater.watchTicks(() => tickSteps(this).describe());
    // Broken releases are traced to their card: jobs a restart cut short go on, and the updater hands over the
    // releases it refuses (HEART-96).
    watchCulprits(this);
    // The move to the release checkout keeps the sessions of a supervisor the new heart can speak to (FIX-135).
    const supervisor = this.d.supervisor;
    if (supervisor)
      this.updater.checkMoves((tag) =>
        moveRestartsSessions(new Git(this.d.paths.repo), tag, () => supervisor.protocol()),
      );
    void this.recover()
      // Once, on the first boot with FIX-107: every planned card's write scope follows the code as it is now. In the
      // background: reading the history may take minutes, and neither the boot nor the tick waits for it (FIX-117).
      .then((resumed) => {
        void this.refreshScopesOnce();
        void this.renameIssueTitlesOnce();
        // A restart a heart action asked for is told in the chat that asked (HEART-157).
        this.inBackground(this.announceRestart(resumed), "telling the chat that asked for the restart");
      })
      .then(() => this.endFinishedCardSessions())
      .then(() => this.readQuotas(true))
      .then(() => Promise.all(this.projects.list().map((p) => this.refreshStatus(p.slug))))
      // The first sweep removes the temp folders of sessions that did not outlive the restart; those reattached to
      // under the supervisor are live, and their cards' folders are kept (ADR 0058).
      .then(() => this.sweepDisk())
      // Agent turns never hold up recovery: lick all resumes last, its interviews in the background.
      .then(() => this.resumeInterviews())
      .catch((e) => this.problem(e));
    this.timer = setInterval(() => {
      // Sessions of a card already done or cancelled end on every interval, before the tick (boros#1709). A failure is
      // a problem like the tick's own, and the tick still runs.
      try {
        this.endFinishedCardSessions();
      } catch (e) {
        this.problem(e);
      }
      this.wake();
    }, tickMs);
    this.janitorTimer = setInterval(() => void this.sweepDisk(), this.d.janitorEveryMs ?? JANITOR_EVERY_MS);
    // A heart left behind the newest release for an hour outside a drain opens one incident for that tag (HEART-159).
    clearInterval(releaseLagTimers.get(this));
    const lagTimer = setInterval(() => void checkReleaseLag(this), RELEASE_LAG_CHECK_MS);
    lagTimer.unref?.();
    releaseLagTimers.set(this, lagTimer);
    // The watchdog's incidents become critical FIX cards once this heart ticks, i.e. is healthy (HEART-172).
    watchWatchdogIncidents(this);
  }

  recordStarted(this: Heart, version: string): void {
    if (!this.startedAs || this.startedAs.version !== null) return;
    this.startedAs.version = version;
    this.systemEvents.record({
      kind: "heart.started",
      project: "",
      card: null,
      actor: "heart",
      data: { version },
    });
  }

  /** Once per start, before the process ends on purpose; a crash leaves no `heart.stopped`. */
  recordStopped(this: Heart): void {
    if (!this.startedAs) return;
    const version = this.startedAs.version ?? "unknown";
    // A heart stopped before its version was read still says that it started.
    this.recordStarted(version);
    this.startedAs = null;
    this.systemEvents.record({
      kind: "heart.stopped",
      project: "",
      card: null,
      actor: "heart",
      data: { version },
    });
  }

  /**
   * The one-off of FIX-107, once per project: the write scopes of its backlog and Ready cards follow the default
   * branch (paths split, moved or deleted by merges, files a release assembles). Each change is posted on its card
   * and goes in the undo log. A project whose cards cannot be read is tried again at the next boot.
   */
  async refreshScopesOnce(this: Heart): Promise<void> {
    for (const project of this.projects.list()) {
      const key = `${SCOPE_REFRESH_ONCE}:${project.slug}`;
      if (this.d.db.kvGet(key)) continue;
      try {
        const cards = await this.cards(project);
        // The project's refresh pass: the tick starts no other one for it meanwhile (FIX-117).
        await this.scopePass(
          project,
          async () => {
            await this.refreshScopes(project, cards, PLANNED);
            this.d.db.kvSet(key, this.now().toISOString());
          },
          true,
        );
      } catch (e) {
        this.problem(e, `refreshing the write scopes of ${project.slug} once`);
      }
    }
  }

  /**
   * The one-off of boros#850, once per project: an open or backlog card whose issue is titled `<OLD-ID> <title>` is
   * rewritten with its own title (cardToIssue titles a card read under its issue reference without the prefix). The
   * old id stays in the issue's block, so the card is still read with its alias, and in `card_aliases`. Closed cards are
   * left as they are. A card whose alias is not recorded yet is skipped, so the old id is never lost. A project whose
   * cards cannot be read or written is tried again at the next
   * boot; a second run writes nothing.
   */
  async renameIssueTitlesOnce(this: Heart): Promise<void> {
    for (const project of this.projects.list()) {
      const key = `${TITLE_RENAME_ONCE}:${project.slug}`;
      if (this.d.db.kvGet(key)) continue;
      try {
        for (const card of await this.cards(project)) {
          if (card.status === "done" || card.status === "cancelled") continue;
          if (!card.alias) continue;
          if (this.cardAliases.idOf(project.slug, card.alias) !== card.id) continue;
          await this.backend.updateCard(project, card);
        }
        this.d.db.kvSet(key, this.now().toISOString());
      } catch (e) {
        this.problem(e, `renaming the issue titles of ${project.slug} once`);
      }
    }
  }

  /**
   * The folder of a card's worktree, found under its id or any old id it had (ADR 0035), or null when none exists.
   */
  keptWorktree(this: Heart, project: Project, card: Card): string | null {
    const ids = new Set<string>([card.id]);
    if (card.alias) ids.add(card.alias);
    const moved = this.cardAliases.idOf(project.slug, card.id);
    if (moved) ids.add(moved);
    for (const row of this.d.db.all<{ alias: string }>(
      "SELECT alias FROM card_aliases WHERE project = ? AND id = ?",
      project.slug,
      card.id,
    ))
      ids.add(row.alias);
    for (const id of ids) {
      const path = join(this.d.paths.worktrees, project.slug, worktreeFolder(id));
      if (existsSync(path)) return path;
    }
    return null;
  }

  /** One janitor sweep (principle 9); its failures are reported, never thrown. */
  async sweepDisk(this: Heart): Promise<void> {
    await this.janitor.sweep().catch((e: unknown) => this.problem(e, "janitor"));
  }

  /**
   * The janitor's removal of a done or cancelled card's worktree: a cancelled card's work is kept on its branch
   * first (and its worktree stays if that fails); a done card's work is merged, so its folder goes in any case.
   */
  async removeEndedWorktree(this: Heart, slug: string, id: string, path: string): Promise<void> {
    const project = this.projects.list().find((p) => p.slug === slug);
    const card = this.cachedCard(slug, id);
    if (!project || !card) return;
    if (card.status === "cancelled") {
      await this.dropWorktree(project, card);
      return;
    }
    const repo = project.repos.find((r) => r.name === card.repo);
    if (repo) await new Git(repo.path).removeWorktree(path);
    if (existsSync(path)) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  }

  /**
   * After a restart (upgrade, crash, reboot) nothing from the previous process is running: end its sessions and
   * release its leases. Each card it interrupted keeps its status (never back in Ready, HEART-22), says it is resuming,
   * and the next tick runs it again in its worktree, resuming its agent session from its checkpoint or, after a crash,
   * from the session it stored; ahead of new cards and whether or not its project eats (see resumeRecovered). A card
   * awaiting approval was not running: it waits for the approval again. A blocked card's run had ended, even if its
   * lease was not released yet: it stays blocked, for its automatic retry or the user.
   *
   * Sessions the session supervisor kept running are attached to again, with all their output (ADR 0058): chats go
   * on; a card's fang finishes its turn first, and only then does its card resume its session the same way.
   * Every other session ends.
   */
  async recover(this: Heart): Promise<string[]> {
    // Once the cards are back as they should be, the heads' unfinished actions go on (FIX-104).
    const run = this.recoverCards().finally(() => this.resumeHeadBatches());
    this.recovering = run.catch(() => {});
    return run;
  }

  async recoverCards(this: Heart): Promise<string[]> {
    const ended = this.now().toISOString();
    const reattached = await this.sessions.reattach();
    const kept = reattached.map((r) => r.info.id);
    this.d.db.run(
      `UPDATE sessions SET state = 'ended', ended_at = ? WHERE state != 'ended'${kept.length > 0 ? ` AND id NOT IN (${kept.map(() => "?").join(", ")})` : ""}`,
      ended,
      ...kept,
    );
    const fangs = new Map<string, Reattached>();
    for (const r of reattached) {
      if (r.info.kind === "fang" && r.info.project && r.info.cardId)
        fangs.set(`${r.info.project}/${r.info.cardId}`, r);
      else this.carryOn(r);
    }
    // What the user asked a Head and the restart cut is taken up now, before the cards are recovered (boros#1717):
    // a Head turn the kept supervisor still runs is finished by carryOn instead.
    this.reclaimHeadMessages(
      new Set(reattached.filter((r) => r.turn !== null && isChat(r.info)).map((r) => r.info.id)),
    );
    // Kept leases hold what their cards have now, even if GitHub cannot be listed below (FIX-136).
    this.repairLeases();
    const leases = this.d.db.all<{ project: string; card_id: string }>("SELECT project, card_id FROM leases");
    // A card whose fang is still working keeps its lease while the fang finishes its turn.
    for (const l of leases)
      if (!fangs.has(`${l.project}/${l.card_id}`))
        this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", l.project, l.card_id);
    const restarted: string[] = [];
    // A card whose run ended without releasing its status holds no lease either: nothing runs it after a restart.
    const orphans: Array<{ project: string; card_id: string }> = [];
    for (const project of this.projects.list()) {
      const cards = await this.cards(project).catch((e) => {
        this.problem(e, `card list of ${project.slug}`);
        return [] as Card[];
      });
      for (const c of cards)
        if (
          (c.status === "in_progress" ||
            c.status === "review" ||
            c.status === "awaiting_approval" ||
            c.status === "merging") &&
          !leases.some((l) => l.project === project.slug && l.card_id === c.id)
        )
          orphans.push({ project: project.slug, card_id: c.id });
    }
    for (const l of [...leases, ...orphans]) {
      const project = this.projects.list().find((p) => p.slug === l.project);
      if (!project) continue;
      const card = (await this.cards(project)).find((c) => c.id === l.card_id);
      if (!card || card.status === "done" || card.status === "cancelled" || card.status === "blocked")
        continue;
      // Held while offline (FIX-77): it stays in progress and resumes with its session once online.
      if (this.connectivity.isHeld(project.slug, card.id)) continue;
      if (
        // Approved and merging when it stopped: the approval was recorded, so it merges without asking again.
        (card.status === "awaiting_approval" || card.status === "merging") &&
        !isAdoptCard(card) &&
        !isLessonsCard(card) &&
        !isRescueCard(card) &&
        this.runner.canResumeApproval(project.slug, card.id)
      ) {
        // Nothing of it was running: its work is pushed and its pull request waits for the user's approval.
        this.resumeApproval(project, card);
        continue;
      }
      if (isAdoptCard(card) || isLessonsCard(card)) {
        // Cheap to do again: the head can ask for the same adoption, and the lessons are still waiting.
        await this.setCardStatus(project, card, "cancelled");
        continue;
      }
      if (isRescueCard(card)) {
        // A rescue is a conversation: it cannot resume by itself. Its work is kept on its branch.
        await new Git(
          this.keptWorktree(project, card) ??
            join(this.d.paths.worktrees, project.slug, worktreeFolder(card.id)),
        )
          .commitAll(`wip(${card.id}): kept at restart`)
          .catch(() => false);
        await this.setCardStatus(project, card, "cancelled");
        await this.backend
          .comment(
            project,
            card,
            "### boros restarted during this rescue\n\nIts work was kept on its branch. Start a new rescue to continue.",
          )
          .catch(() => {});
        continue;
      }
      const fang = fangs.get(`${project.slug}/${card.id}`);
      if (fang) {
        fangs.delete(`${project.slug}/${card.id}`);
        this.inBackground(this.drainFang(project, card, fang), `the fang of ${card.id} after the restart`);
        continue;
      }
      // Its run resumes in the same worktree and session (HEART-22): it keeps its status and is never put back in
      // Ready. The first tick starts it again, ahead of new cards.
      restarted.push(`${project.slug}/${card.id}`);
      this.rememberResume(`${project.slug}/${card.id}`);
      await this.noteResuming(project, card);
    }
    // Fangs whose card does not run again (done, cancelled, blocked, awaiting approval) only finish their turn.
    for (const r of fangs.values()) {
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", r.info.project, r.info.cardId);
      this.carryOn(r);
    }
    await this.forgetStaleCheckpoints();
    return restarted;
  }

  /**
   * A session that outlived the restart: a chat goes on, and a turn it was taking is handled like any head turn when
   * it ends. Any other session's owner did not survive the restart: it finishes its turn, then ends.
   */
  carryOn(this: Heart, r: Reattached): void {
    const { info, turn } = r;
    // An operator's session is stored as a head but is no chat: it finishes its turn and ends (boros#793).
    if (isChat(info)) {
      if (info.kind === "global") this.heads.set("", info.id);
      // Under way: the update waits for it, and its message is not taken up a second time (boros#1717).
      if (turn) this.reattachedTurnStarted(info.id);
      if (turn)
        this.inBackground(
          turn.then(async (t) => {
            try {
              if (!t.isError) await this.handleHeadOutput(info.project, t.text, info.id);
            } finally {
              // The message the turn answered is settled, or taken up again (boros#1717).
              this.settleReattachedTurn(info.id, t.isError);
            }
          }),
          `the head turn of chat ${info.id} after the restart`,
        );
      return;
    }
    this.inBackground(
      this.finishTurn(info.id, turn).then(() => {}),
      `session ${info.id} after the restart`,
    );
  }

  /** Wait for a reattached session's running turn (at most drainTurnMs), then end the session. */
  async finishTurn(
    this: Heart,
    sessionId: string,
    turn: Promise<unknown> | null,
  ): Promise<"finished" | "stopped"> {
    let outcome: "finished" | "stopped" = "finished";
    if (turn) {
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<"stopped">((resolve) => {
        timer = setTimeout(() => resolve("stopped"), this.d.drainTurnMs ?? DRAIN_TURN_MS);
      });
      outcome = await Promise.race([turn.then(() => "finished" as const), limit]);
      clearTimeout(timer);
      if (outcome === "stopped")
        await this.sessions
          .interrupt(sessionId)
          .catch((e: unknown) =>
            this.d.log?.warn(
              `session ${sessionId}: could not interrupt its turn after the restart; ending it anyway (${String(e)})`,
            ),
          );
    }
    this.sessions.end(sessionId);
    return outcome;
  }

  /**
   * A card whose fang outlived the restart: its turn ends first, so no work is cut. Then, like any card a restart
   * interrupted, it keeps its status and resumes that session in the same worktree on the next tick (HEART-22).
   */
  async drainFang(this: Heart, project: Project, card: Card, fang: Reattached): Promise<void> {
    const outcome = await this.finishTurn(fang.info.id, fang.turn);
    this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
    const current = this.cachedCard(project.slug, card.id) ?? card;
    if (current.status !== "in_progress" && current.status !== "review") return;
    if (outcome === "stopped")
      this.d.log?.warn(
        `${card.id}: its fang's turn did not finish in time after the restart and was stopped`,
      );
    this.rememberResume(`${project.slug}/${card.id}`);
    await this.noteResuming(project, current);
  }

  /**
   * A checkpoint is cleared when its card's run ends (HEART-22). A card that will never resume ends its run here: it
   * was done, cancelled or blocked while boros was down, it is gone, or its project was removed. Its checkpoint is
   * cleared, so the janitor may remove its worktree (principle 9).
   */
  async forgetStaleCheckpoints(this: Heart): Promise<void> {
    for (const key of this.runner.checkpoints.keys()) {
      const slash = key.indexOf("/");
      const slug = key.slice(0, slash);
      const id = key.slice(slash + 1);
      const project = this.projects.list().find((p) => p.slug === slug);
      if (!project) {
        this.runner.checkpoints.clear(slug, id);
        continue;
      }
      const cards = await this.cards(project).catch((e: unknown) => {
        // Unknown for now: the checkpoint is kept, and the card's resume decides later.
        this.problem(e, `card list of ${slug} to check the checkpoint of ${id}`);
        return null;
      });
      if (!cards) continue;
      const card = cards.find((c) => c.id === id);
      if (!card || ENDED.has(card.status)) this.runner.checkpoints.clear(slug, id);
    }
  }

  /** Say on the card and to the user that a card a restart interrupted resumes where it stopped. */
  async noteResuming(this: Heart, project: Project, card: Card): Promise<void> {
    const checkpoint = this.runner.checkpoints.get(project.slug, card.id);
    const why = checkpoint ? checkpointReasonText(checkpoint.reason) : CRASH_REASON;
    // Without its worktree (it never got that far, or it was lost) it continues on its branch, never over it.
    const worktree = this.keptWorktree(project, card) !== null;
    const waiting = checkpoint?.question
      ? "It still waits for your answer; the answer resumes its agent session."
      : worktree
        ? "It resumes its agent session in the same worktree, on its branch."
        : "It continues on its branch if it has one, otherwise starts from the default branch.";
    await this.backend
      .comment(project, card, `### boros is resuming this card\n\n${why}\n\n${waiting}`)
      .catch((e: unknown) => this.problem(e, `resuming note on ${card.id}`));
    this.notify("card.handoff", `${card.id} is resuming`, `${why} ${waiting}`, `/p/${project.slug}/board`);
  }

  /** Cards a restart interrupted (project/card): the tick starts them again first. Kept across restarts. */
  resumeList(this: Heart): string[] {
    const raw = this.d.db.kvGet(RESUME_KEY);
    if (!raw) return [];
    try {
      const value: unknown = JSON.parse(raw);
      return Array.isArray(value) ? value.filter((k): k is string => typeof k === "string") : [];
    } catch (e) {
      this.problem(new Error(`unreadable ${RESUME_KEY}: ${e instanceof Error ? e.message : String(e)}`));
      return [];
    }
  }

  saveResumeList(this: Heart, keys: string[]): void {
    this.d.db.kvSet(RESUME_KEY, keys.length > 0 ? JSON.stringify(keys) : "");
  }

  rememberResume(this: Heart, key: string): void {
    const keys = this.resumeList();
    if (!keys.includes(key)) this.saveResumeList([...keys, key]);
  }

  stop(this: Heart): void {
    this.recordStopped();
    this.connectivity.stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.janitorTimer) clearInterval(this.janitorTimer);
    clearInterval(releaseLagTimers.get(this));
    releaseLagTimers.delete(this);
    stopWatchdogIncidents(this);
    this.status.stop();
    this.eventConsumers.stop();
    // Approval requests still waiting to be told: the next process asks again as their cards wait again.
    this.approvalNotices.stop();
  }

  brainVersion(this: Heart): string {
    return this.instructions.version();
  }

  /** The health contract the out-of-band watchdog polls (ADR 0041). */
  async health(this: Heart): Promise<HealthReport> {
    const build = await this.build;
    const report = healthReport({
      db: this.d.db,
      build,
      lastTickAt: this.lastTickAt,
      updating: this.updater.holding(),
      drainDeadline: this.updater.drain()?.deadline ?? null,
      runningCards: this.busyCards().length,
    });
    // The tick step under way, so a hung tick names where it hangs (FIX-240).
    const step = tickSteps(this).current();
    const tick = step
      ? {
          step: step.step,
          since: new Date(step.since).toISOString(),
          seconds: Math.max(0, Math.floor((this.now().getTime() - step.since) / 1000)),
        }
      : null;
    // The version boros refused while it keeps running an older one (HEART-159).
    const blocked = this.updater.blockedUpdate();
    const update = {
      ...report.update,
      blocked: blocked
        ? {
            name: blocked.name,
            commit: blocked.commit,
            running: blocked.running,
            why: blocked.why,
            since: blocked.since,
          }
        : null,
    };
    return { ...report, update, tick };
  }

  /**
   * Cards held while offline that no run of this process holds (it ended held, or the heart restarted meanwhile):
   * each starts again, on its branch and in its worktree, and resumes its fang's session (FIX-77).
   */
  async resumeHeld(this: Heart): Promise<string[]> {
    if (this.connectivity.isOffline()) return [];
    const resumed: string[] = [];
    for (const h of this.connectivity.held()) {
      const key = `${h.project}/${h.card}`;
      if (this.running.has(key)) continue;
      const project = this.projects.list().find((p) => p.slug === h.project);
      const card = project ? this.cachedCard(h.project, h.card) : null;
      this.connectivity.release(h.project, h.card);
      if (!project || !card || card.status === "done" || card.status === "cancelled") continue;
      // An approved card held during its merge merges on; any other held card runs again from its session.
      if (
        (card.status === "awaiting_approval" || card.status === "merging") &&
        this.runner.canResumeApproval(project.slug, card.id)
      )
        this.resumeApproval(project, card);
      else this.launch(project, card);
      resumed.push(key);
    }
    return resumed;
  }

  /** What the apps show about the connection (FIX-77). */
  connectivityState(this: Heart): ConnectivityState {
    const since = this.connectivity.offlineSince();
    return {
      offlineSince: since ? since.toISOString() : null,
      offlineSinceClock: since ? clock(since) : null,
      heldCards: this.connectivity.held().length,
      queuedWrites: this.connectivity.queued().length,
    };
  }

  /**
   * After a self-update: the boot is healthy only once every project passed its round trip and the heart ran a full
   * tick (the boot probe), and no burst of identical heart.problem came within the burst window (HEART-154). Then the
   * update is reported and the doctor runs. A failed probe or a burst rolls back through the deploy guard, with one
   * notification from the rolled-back heart. A rollback by the deploy guard is reported at once, or, when this heart has
   * boros's own project, traced to its culprit card, reverted and told by the culprit's incident (HEART-96).
   */
  afterBoot(
    this: Heart,
    doctor: () => Promise<{ ok: boolean; output: string }>,
    timing: BootTiming = {},
  ): void {
    const record = deployRecord(this.d.paths.home);
    if (!record) return;
    const rolled = record as typeof record & { rolledBack?: boolean; reason?: string };
    if (rolled.rolledBack) {
      clearDeploy(this.d.paths.home);
      const name = record.toTag ?? record.to.slice(0, 7);
      const why = typeof rolled.reason === "string" ? rolled.reason : "did not stay up";
      recordBlocked((k, v) => this.d.db.kvSet(k, v), {
        commit: record.to,
        name,
        running: record.fromTag ?? record.from.slice(0, 7),
        why: `rolled back: ${why}`,
        at: this.now(),
      });
      // Traced to the card that broke it, which is reverted and runs again: its incident tells the user (HEART-96).
      if (
        afterRollback(this, {
          kind: "rolled_back",
          from: record.from,
          to: record.to,
          name,
          step: why.split("\n")[0]?.slice(0, 300) ?? why,
          log: why,
        })
      )
        return;
      this.notify(
        "heart.problem",
        "boros rolled back an update",
        `${name} ${why}`.slice(0, 220) +
          `; boros is back on ${record.from.slice(0, 7)}. Start a rescue to fix it.`,
      );
      return;
    }
    const watch = { probed: false, waited: false, failed: false };
    const fail = (why: string) => {
      if (watch.failed) return;
      watch.failed = true;
      clearTimeout(timer);
      this.inBackground(this.rollBackUpdate(why), "rolling back the update");
    };
    const healthy = () => {
      if (watch.failed || !watch.probed || !watch.waited) return;
      clearDeploy(this.d.paths.home);
      void doctor().then((r) => {
        if (r.ok)
          this.notify(
            "card.finished",
            "boros updated itself",
            `Now on ${record.to.slice(0, 7)}; boros doctor passed.`,
          );
        else this.notify("heart.problem", "boros updated, but boros doctor failed", r.output.slice(-300));
      });
    };
    const windowMs = timing.burstWindowMs ?? BURST_WINDOW_MS;
    const burst = new ProblemBurst({
      since: this.now(),
      windowMs,
      size: timing.burstSize,
      onBurst: (text, count) =>
        fail(
          `sent the same heart.problem ${count} times right after its boot (${text.replace(/\s+/g, " ")})`,
        ),
    });
    this.watchProblems(burst);
    const timer = setTimeout(
      () => {
        watch.waited = true;
        healthy();
      },
      Math.max(timing.healthyAfterMs ?? HEALTHY_AFTER_MS, windowMs),
    );
    timer.unref?.();
    this.inBackground(
      probeBoot({
        projects: () => this.projects.list(),
        listCards: (p) => this.d.backend.listCards(p),
        roundTrip: (p) => outboxRoundTrip(this.d.db, p.repos[0]?.github ?? p.slug, this.now()),
        tick: () => this.tick(),
        offline: async (e) => (await this.connectivity.failed(e)) === "offline",
        stopped: () => this.startedAs === null,
        retryMs: timing.probeRetryMs,
      }).then((outcome) => {
        if (outcome.ok === true) {
          watch.probed = true;
          healthy();
        } else if (outcome.ok === false) fail(`failed its boot probe: ${outcome.why}`);
      }),
      "the boot probe",
    );
  }

  /** Every heart.problem notification sent from now on reaches `burst`, read from the event log (ADR 0072). */
  watchProblems(this: Heart, burst: ProblemBurst): void {
    if (watchedProblems.has(this)) return;
    watchedProblems.add(this);
    heldProblemWatch.set(this, burst);
    this.eventConsumers.register(PROBLEM_CONSUMER, (event) => {
      if (event.kind !== "notification.created" || event.data.event !== "heart.problem") return;
      const row = this.d.db.get<{ title: string; body: string }>(
        "SELECT title, body FROM notifications WHERE id = ?",
        event.data.notification,
      );
      if (row) burst.seen(`${row.title}: ${row.body}`, new Date(event.at));
    });
  }

  /**
   * The update failed its boot probe or burst: the deploy guard rolls it back at the next boot (its existing path),
   * so running cards are checkpointed and the heart restarts now. The rolled-back heart sends the one notification.
   */
  async rollBackUpdate(this: Heart, why: string): Promise<void> {
    if (!requestRollback(this.d.paths.home, why)) return;
    this.d.log?.warn(`the update ${why}: rolling it back`);
    await this.checkpointRunning();
    const restart = this.d.update?.restart;
    if (restart) {
      restart();
      return;
    }
    this.recordStopped();
    process.exit(0);
  }

  /**
   * Right before the process ends on purpose (a self-update): fang turns still under way past the drain deadline are
   * aborted (HEART-118), then every running card's work is committed on its branch with its checkpoint stored, so it
   * resumes its session in the same worktree after the restart (HEART-22). A card waiting for the user keeps its
   * question, and the answer resumes the same session. A card awaiting approval runs nothing: it waits for the
   * approval again. Holds the merge lock, so no merge starts while the restart is near.
   */
  async checkpointRunning(this: Heart, reason: CheckpointReason = "self-update"): Promise<void> {
    await this.runner.abortTurns(ABORT_WAIT_MS);
    await this.mergeLock(() => this.checkpointCards(reason));
  }

  /**
   * On SIGTERM or SIGINT: checkpoint every running card before the process exits, without waiting for a merge (the
   * signal may be followed by a kill). A merge cut short is recovered at the next boot like a crash.
   */
  async checkpointForExit(this: Heart, signal: "SIGTERM" | "SIGINT"): Promise<void> {
    await this.checkpointCards(signal);
  }

  async checkpointCards(this: Heart, reason: CheckpointReason): Promise<void> {
    for (const { project: slug, card } of this.runner.activeCards()) {
      if (this.runner.awaitingApproval(slug, card.id)) continue;
      const project = this.projects.list().find((p) => p.slug === slug);
      if (!project) continue;
      await this.runner
        .checkpoint(project, card, reason)
        .catch((e: unknown) => this.problem(e, `checkpoint of ${slug}/${card.id}`));
    }
  }

  /** Card keys currently executing (project/card). */
  runningCards(this: Heart): string[] {
    return [...this.running.keys()];
  }

  /** Wait for every running card (tests). */
  async idle(this: Heart): Promise<void> {
    while (
      this.running.size > 0 ||
      this.adoptions.size > 0 ||
      this.continuing.size > 0 ||
      this.lessons.running().length > 0
    )
      await Promise.allSettled([
        ...this.running.values(),
        ...this.adoptions,
        ...this.continuing,
        ...this.lessons.running(),
      ]);
    await this.interviews.idle();
  }

  /** Scopes leased right now (for the UI). */
  leases(this: Heart): Array<{ project: string; card: string; scopes: string[] }> {
    return this.d.db
      .all<{ project: string; card_id: string; scopes: string }>("SELECT * FROM leases")
      .map((r) => ({
        project: r.project,
        card: r.card_id,
        scopes: (JSON.parse(r.scopes) as Array<{ repo: string; glob: string }>).map(
          (x) => `${x.repo}:${x.glob}`,
        ),
      }));
  }
}

/** A Head's chat (a project's head or the global one); an operator's session is stored as a head but is no chat. */
function isChat(info: { kind: string; role: string }): boolean {
  return (info.kind === "head" && info.role !== "operator") || info.kind === "global";
}
