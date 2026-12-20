import { realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Card, type Project, pullRequestTitle } from "@boros/shared";
import { z } from "zod";
import { stopOutcome } from "../../attempts/record";
import { isBudgetRefusal } from "../../connectivity/connectivity";
import { fangDocs } from "../../docscope/messages";
import { Git } from "../../git";
import { cardBrief } from "../../project/brief";
import { LESSONS_FILE } from "../../project/lessons";
import { worktreeFolder } from "../../provisioning/worktrees";
import { effectiveRisk } from "../../scheduler/risk";
import { parseScope } from "../../scheduler/scope";
import type { StartSession } from "../../sessions/manager";
import { type FangReport, parseVerification } from "../../sessions/protocol";
import type { Commit, ItemResult } from "../../sweep/outcome";
import { proofMessage, proofSection, provenByMergeGate } from "../proof";
import { type BlockCause, type RecoveryPlan, stopComment } from "../recovery";
import { readSplit, splitBrief } from "../replan";
import { answeredAfterRestart, lastReport, resumedPrompt, resumeSeed, seededPrompt } from "../resume";
import { verifierList } from "../review";
import type { CardRunner } from "../runner";
import { scopeMatcher } from "../write-request";
import { deletedBranchWork } from "./branches";
import { freshSessionNote } from "./resume";
import {
  branchHasOnlyHeartLessons,
  ciLogKey,
  cwdFolderName,
  ENDED,
  errorText,
  lessonDiffs,
  type Outcome,
  prBody,
  QuotaParked,
  restartHead,
  resumeBrief,
  retryBrief,
  STOPPED,
  unchangedReport,
} from "./support";
import { PreTurnStall, preparingRuns } from "./turns";

/** A fang's claim that the card is already satisfied: the evidence per criterion. */
const AlreadyDone = z.array(
  z.object({ criterion: z.number().int().min(1), evidence: z.string().trim().min(1).max(2_000) }),
);

/** The evidence of each acceptance criterion, in order; null unless the claim covers every one the merge gate does not prove (FIX-239). */
function claimedEvidence(acceptance: string[], claim: unknown): string[] | null {
  const read = AlreadyDone.safeParse(claim);
  if (!read.success || acceptance.length === 0) return null;
  const evidence = acceptance.map((criterion, i) =>
    provenByMergeGate(criterion)
      ? ""
      : read.data
          .filter((e) => e.criterion === i + 1)
          .map((e) => e.evidence)
          .join(" "),
  );
  const claimed = acceptance.every((criterion, i) => provenByMergeGate(criterion) || evidence[i] !== "");
  const real = acceptance.some((criterion) => !provenByMergeGate(criterion));
  return claimed && real ? evidence.map((e) => e || "Proven by the merge gate.") : null;
}

/** What the verifier is told when it checks such a claim instead of review findings (there is no diff). */
const CLAIM_CHECK = [
  "## What you verify in this session",
  "There is no review and no diff: the run changed nothing, because its fang says the default branch already meets",
  "this card. Each numbered item below is its claim that one acceptance criterion already holds, with its evidence.",
  "Confirm an item only when you find in the code of your worktree that the criterion is really met: read the code and",
  "its tests, never take the evidence on trust. When in doubt, do not confirm. Answer for every item.",
].join("\n");

/**
 * Whether a run with this retry cause implements the card (a conflict, a cancelled CI or CI red on GitHub
 * infrastructure only resolves it).
 */
function implemented(cause: string | undefined): boolean {
  return cause !== "conflict" && cause !== "ci_cancelled" && cause !== "ci_infrastructure";
}

/** The commits of a branch since `base`, newest first; none when git cannot list them. */
async function branchCommits(git: Git, base: string): Promise<Commit[]> {
  const out = await git.run("log", "--format=%H%x09%s", `${base}..HEAD`).catch(() => "");
  return out
    .split("\n")
    .filter((l) => l.includes("\t"))
    .map((l) => {
      const [sha = "", ...subject] = l.split("\t");
      return { sha, subject: subject.join("\t") };
    });
}

/** How long a stalled preparation waits for its status write before the stop goes on. */
const STALL_STATUS_WAIT_MS = 5_000;

/** The stop a stalled preparation recorded, by `project/card`: put back when a scope widening that outlived it lands. */
const stalledStops = new Map<string, { why: string; plan: RecoveryPlan }>();

/** Running a card from start to its outcome, and stopping it. */
export class RunnerRun {
  /** Run `go` as (part of) the card's attempt, recorded however it ends (HEART-145). */
  async recorded(
    this: CardRunner,
    project: Project,
    card: Card,
    go: () => Promise<Outcome>,
  ): Promise<Outcome> {
    // Phases a stopped heart left open end now, before this run opens its own (HEART-165).
    this.phases.closeOpen(project.slug, card.id);
    this.attempts.begin(project.slug, card.id);
    let result: Outcome | null = null;
    try {
      result = await go();
      return result;
    } finally {
      try {
        this.attempts.close(project.slug, card.id, result);
      } catch (e) {
        // A record only: it never changes how the run ended.
        this.d.notify("heart.problem", `Could not record ${card.id}'s attempt`, errorText(e));
      }
    }
  }

  run(this: CardRunner, project: Project, card: Card): Promise<Outcome> {
    return this.recorded(project, card, () => this.runCard(project, card));
  }

  async runCard(this: CardRunner, project: Project, card: Card): Promise<Outcome> {
    const key = `${project.slug}/${card.id}`;
    const run = {
      card,
      fang: null,
      cancelled: null,
      research: null,
      extendedTo: null,
      conversing: false,
      pauseFor: null,
    };
    this.active.set(key, run);
    preparingRuns.add(run);
    let outcome: Outcome | null = null;
    try {
      outcome = await this.execute(project, card);
      return outcome;
    } catch (e) {
      // Offline: the card is held, never blocked; it resumes with its session when the connection returns.
      if (this.heldRuns.delete(key)) {
        outcome = "held";
        return outcome;
      }
      // GitHub refused a read for its rate budget (FIX-181): no fault of the card's, and a block would only retry it
      // into the same refusal. It goes back to Ready, its work kept, and starts again once the budget resets.
      // A kill switch stopped it (HEART-36): whatever the interrupted step threw, the card goes back to Ready.
      if (this.aborts.has(key)) {
        outcome = await this.aborted(project, card, this.active.get(key)?.fang ?? null);
        return outcome;
      }
      if (isBudgetRefusal(e)) {
        outcome = await this.budgetRefused(project, card, e);
        return outcome;
      }
      // A run that crashed leaves nobody to move its card on: it is blocked with the error as its reason.
      await this.blockCrashed(project, card, e);
      throw e;
    } finally {
      const fang = this.active.get(key)?.fang;
      if (fang) {
        this.questions.delete(fang);
        this.freshStarts.delete(fang);
      }
      // The run ended in this process: nothing of it is left for a restart to resume, unless it is held.
      if (outcome !== "held") {
        this.resumable.forget("fang", project.slug, card.id);
        // Nor its checkpoint: its worktree is no longer kept for a resume (HEART-22).
        this.checkpoints.clear(project.slug, card.id);
        // Nor any quota wake-up: a parked card's stays until it is due.
        this.d.wakeups?.clear(project.slug, card.id);
        // Nor a place in the merge queue (a merged card left it already).
        this.d.queue?.leave(project.slug, card.id, `its run ended: ${outcome ?? "it crashed"}`);
      }
      this.takeDocDrift(project, card);
      this.restarts.delete(key);
      this.aborts.delete(key);
      this.active.delete(key);
      this.parked.delete(key);
      if (outcome && ENDED.has(outcome)) this.removeAgentTemp(project, card);
    }
  }

  /**
   * A run GitHub's read budget refused (FIX-181): its card goes back to Ready with no block and no recovery entry; the
   * scheduler holds every start until the budget resets, and the tick says so once. Its worktree's work is kept.
   */
  async budgetRefused(this: CardRunner, project: Project, card: Card, error: unknown): Promise<Outcome> {
    const why = `GitHub's read budget is in reserve: ${error instanceof Error ? error.message : String(error)}`;
    const fang = this.active.get(`${project.slug}/${card.id}`)?.fang ?? null;
    if (fang) {
      this.d.tell(project.slug, fang, `Back to Ready: ${why}. Its next run continues on its branch.`);
      this.d.sessions.end(fang);
    }
    this.attempts.note(project.slug, card.id, "returned", why);
    // A write: the reserve is kept for writes, so it goes through.
    await this.d.setCardStatus(project, this.current(project, card), "ready");
    return "dropped";
  }

  /** Block a card whose run threw, unless it already ended; never throws, the caller reports the error. */
  async blockCrashed(this: CardRunner, project: Project, card: Card, error: unknown): Promise<void> {
    const why = `The run crashed: ${error instanceof Error ? error.message : String(error)}`;
    const fang = this.active.get(`${project.slug}/${card.id}`)?.fang ?? null;
    this.attempts.note(project.slug, card.id, "crash", why);
    try {
      // A GitHub that cannot be listed must not leave the card in progress: the cached card decides (FIX-171).
      const cards = await this.d.backend.listCards(project).catch(() => [this.current(project, card)]);
      const now = cards.find((c) => c.id === card.id);
      if (now && (now.status === "done" || now.status === "cancelled")) return;
      const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
      const kept = await this.keepStopped(project, card, worktree, `wip(${card.id}): crashed`).catch(
        () => "",
      );
      this.saveRetry(project.slug, card.id, null);
      const plan = this.planRecovery(project, card, "crash", why);
      await this.d.setCardStatus(project, card, "blocked");
      // The comment is a courtesy: the status and the notification below matter more.
      const comment = [stopComment("crash", why, plan), kept].filter((x) => x !== "").join("\n\n");
      await this.d.backend.comment(project, card, comment).catch(() => {});
      if (fang) {
        this.d.tell(project.slug, fang, `${STOPPED}${why}`);
        this.d.sessions.end(fang);
      }
      const body = [why.slice(0, 200), kept].filter((x) => x !== "").join("\n");
      this.d.notify("card.blocked", `${card.id} blocked`, body, `/p/${project.slug}`);
    } catch (e) {
      this.d.notify("heart.problem", `Could not block ${card.id}`, String(e).slice(0, 200));
    }
  }

  /** Remove the temporary folders the card's sessions got from their runtime (the per-cwd folder of its worktree). */
  removeAgentTemp(this: CardRunner, project: Project, card: Card): void {
    const worktrees = [this.d.worktreesDir];
    try {
      worktrees.push(realpathSync(this.d.worktreesDir));
    } catch {
      // No worktrees folder left to resolve: the path as configured is the one sessions ran in.
    }
    const names = new Set(
      worktrees.map((w) => cwdFolderName(join(w, project.slug, worktreeFolder(card.id)))),
    );
    for (const root of this.d.agentTempDirs ?? [])
      for (const name of names) rmSync(join(root, name), { recursive: true, force: true, maxRetries: 3 });
  }

  async execute(this: CardRunner, project: Project, card: Card): Promise<Outcome> {
    const s = this.d.settings.get();
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`unknown repo ${card.repo}`);
    const risk = effectiveRisk(card, project.slug, s);
    const git = new Git(repo.path);
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
      new Date().toISOString(),
    );
    const prepare = <T>(step: string, go: (signal?: AbortSignal) => Promise<T>) =>
      this.prepareTurn(project, card, step, go);
    let merged = false;
    let startedWorktree = false;
    let preparationStalled = false;
    // A card checkpointed while it waited for the user keeps waiting for the answer (HEART-22).
    const checkpoint = this.checkpoints.get(project.slug, card.id);
    try {
      // The run an automatic retry follows may have failed after its merge landed (FIX-59): nothing is left to do. A
      // retry the user or the head asked for runs, and opens a new pull request.
      if (this.retryOf(project.slug, card.id)?.cause) {
        const merged = await prepare("checking the previous pull request", () =>
          this.mergedPullRequest(project, card),
        );
        if (merged) return await this.finishMerged(project, card, repo.path, merged);
      }
      const hasRemote = (
        await prepare("checking for origin", () => git.tryRun("remote", "get-url", "origin"))
      ).ok;
      // Pruned: a branch deleted on the remote (its pull request closed) must not count as the card's.
      if (hasRemote) await prepare("fetching origin", () => git.tryRun("fetch", "--prune", "origin"));
      const branch = await prepare("locating the card branch", () => this.runBranch(project.slug, card, git));
      const defaultBranch = await prepare("reading the default branch", () => git.defaultBranch());
      const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
      if (!checkpoint?.question)
        await prepare("marking the card in progress", () =>
          this.d.setCardStatus(project, card, "in_progress"),
        );
      this.holdWhileGitHubFails();
      this.d.db.kvSet(`branch:${project.slug}/${card.id}`, branch);
      // A card whose dependency waits in the merge queue starts from that card's branch (FIX-57).
      const from = await prepare("checking the dependency branch", () =>
        this.queueStart(project, card, git, hasRemote, base),
      );
      startedWorktree = true;
      const start = await prepare("opening the worktree", (signal) =>
        this.openWorktree(project, card, git, worktree, branch, from?.ref ?? base, signal),
      );
      if (from && !start.resumed) this.recordQueueBase(project.slug, card.id, from);
      // What the card itself changed is read against where it started: its queued dependency's work is not its own.
      const work = this.queueBaseOf(project.slug, card.id)?.sha ?? base;
      const retry = this.retryOf(project.slug, card.id);
      const wt = new Git(worktree);
      const startSha = await prepare("reading the worktree HEAD", () => wt.head());
      // Read in every run, so a reason recorded for a run that never restarted does not outlive it.
      const restartReason = this.resumable.takeReason(project.slug, card.id);
      if (start.interrupted) this.restarts.set(`${project.slug}/${card.id}`, restartReason);
      const cause = start.resumed ? retry?.cause : undefined;
      const keptWork = await prepare("reading unfinished work", () => wt.readKept(branch));
      // A run the heart's restart cut short resumes its fang with its whole context. A retry for a cause the heart
      // remedies first (a rebase) starts a fresh fang, as any retry does.
      const previous =
        start.interrupted && cause === undefined
          ? (this.resumable.interrupted("fang", project.slug, card.id, worktree) ??
            this.checkpointed(project.slug, card.id, worktree))
          : null;
      // Without a session to resume, an interrupted run starts a fresh one seeded with the work so far.
      const seeded = start.interrupted && cause === undefined && !retry && !previous;
      // The fang session the interrupted run used, whose last report seeds a fresh one (read before it is replaced).
      const earlier = start.interrupted ? this.lastFangSession(project.slug, card.id) : null;
      const question = previous ? (checkpoint?.question ?? null) : null;
      // The question's session could not be resumed: a fresh fang starts, so the card goes in progress, bounded like
      // the write above (no turn supervises the run yet).
      if (checkpoint?.question && !question)
        await prepare("marking the card in progress", () =>
          this.d.setCardStatus(project, card, "in_progress"),
        );
      this.d.notify("card.started", `${card.id} started`, card.title, `/p/${project.slug}`);

      // The docs the card's text points at join its write scope before the fang starts (BRAIN-6).
      const planned = await prepare("checking documentation scope", () =>
        this.widenForDocs(project, card, worktree, work, true),
      );
      card = planned.card;
      const references = await prepare("checking out references", () =>
        this.d.references.checkoutAll(card.references),
      );
      const splitOf = readSplit(this.d.db, project.slug, card.id);
      const brief = cardBrief(project, { ...card, risk }, { references, preyDir: this.d.preyDir });
      const readDirs = [
        ...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path),
        ...references.map((r) => r.dir),
        this.d.preyDir,
      ];
      const fangSpec: StartSession = {
        project: project.slug,
        kind: "fang",
        role: "fang",
        risk,
        ...(card.modelOverride ? { modelOverride: card.modelOverride } : {}),
        title: `${card.id} ${card.title}`,
        cardId: card.id,
        cwd: worktree,
        level: "executor",
        instructions: this.d.instructions.fang(
          [
            brief,
            // Fetched just above, once for the whole start of the run.
            await prepare("reading related cards", () =>
              this.relatedFacts(project, card, worktree, { fetch: false }),
            ),
            fangDocs(planned.plan),
            retry
              ? retryBrief(retry, start, branch, defaultBranch)
              : start.resumed
                ? resumeBrief(branch)
                : "",
            this.d.db.kvGet(ciLogKey(project.slug, card.id)) ?? "",
            // A sweep card's items, each to fix in a commit of its own (HEART-125).
            this.sweeps?.brief(project.slug, card) ?? "",
            // A piece of a split card leaves its sibling pieces' files alone (FIX-222).
            splitOf ? splitBrief(splitOf, card.id) : "",
            keptWork
              ? `Work an earlier run left unfinished is kept at \`${keptWork.ref}\`. boros gives back what still fits when it rebases; check with \`git diff HEAD ${keptWork.ref}\` that nothing you need is missing.`
              : "",
            retry?.cause === "conflict" || retry?.cause === "ci_failed"
              ? (this.d.conflictProtocol?.() ?? "")
              : "",
          ]
            .filter((x) => x !== "")
            .join("\n\n"),
        ),
        readDirs,
        skillDirs: [],
        allowWebSearch: false,
      };
      // Resumed under its own id: its history, its cost and its chat in the apps carry on.
      const fang = this.d.sessions.start(
        previous ? { ...fangSpec, id: previous.session, resume: previous.runtimeSessionId } : fangSpec,
      );
      this.resumable.remember("fang", project.slug, card.id, fang.id, worktree);
      const implement = "Implement this card now. Finish with the boros-report block.";
      /** The user's answer to the question the card waited on across the restart, once given. */
      let answered: string | null = null;
      const seed = async (signal?: AbortSignal) => {
        const said = this.d.sessions
          .messages(earlier ?? fang.id)
          .filter((m) => m.role === "assistant")
          .map((m) => m.text);
        const prompt = seededPrompt(
          restartReason,
          implement,
          await resumeSeed(worktree, base, lastReport(said)),
        );
        signal?.throwIfAborted();
        this.freshened.add(fang.id);
        return answered === null
          ? prompt
          : `${prompt}\n\nThe user answered the earlier question: ${answered}`;
      };
      if (previous)
        this.freshStarts.set(fang.id, async () => {
          await this.d.backend
            .comment(project, card, freshSessionNote("fang", restartReason))
            .catch((e: unknown) =>
              this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
            );
          this.d.sessions.end(fang.id);
          this.d.sessions.start({ ...fangSpec, id: fang.id });
          return await seed();
        });
      const entry = this.active.get(`${project.slug}/${card.id}`);
      if (entry) {
        entry.fang = fang.id;
        entry.research = { risk, brief, readDirs };
      }
      const cancelled = () => this.cancelled(project, card, fang.id, worktree);

      const windowStart = this.d.windowPct();
      // A retry for a conflict or a failed CI starts on the current default branch (ADR 0040).
      let rebased = false;
      let resolution: FangReport | null = null;
      // The heart's lessons commits vanish into the squash a conflicted rebase makes: keep their diffs to judge by.
      let heartLessonDiffs: string[] = [];
      // A resolution an earlier run left unfinished needs its rebase again, whatever brought the card back.
      if (cause === "conflict" || cause === "ci_failed" || (keptWork && keptWork.op !== null)) {
        heartLessonDiffs = await prepare("reading earlier lesson commits", () =>
          lessonDiffs(wt, card.id, base),
        );
        const step = await this.rebaseRetry(project, card, fang.id, worktree, base, defaultBranch);
        if (step.kind === "cancelled") return await cancelled();
        if (step.kind === "stopped")
          return await this.stop(project, card, fang.id, worktree, step.why, "conflict");
        rebased = step.moved;
        resolution = step.report;
        // Publish the rebase at once: a run that stops later keeps its work on top of it, so the next retry finds
        // the local branch ahead of the remote one instead of resetting it to the pre-rebase remote branch.
        if (hasRemote && rebased)
          await prepare("publishing the rebased branch", () => wt.push(branch, { rewritten: true }));
      }
      // A card checkpointed while it waited for the user resumes its session with the answer.
      if (question !== null) {
        answered = await this.awaitAnswer(project, card, fang.id, question);
        if (answered === null) return await cancelled();
      }
      let first = implement;
      if (previous) {
        const head = await prepare("reading the resumed branch", () => restartHead(worktree, branch, base));
        first =
          answered === null
            ? resumedPrompt(restartReason, head)
            : answeredAfterRestart(restartReason, head, answered);
      } else if (seeded) first = await prepare("preparing the resumed prompt", seed);
      // A card that waited for others starts with their work (FIX-218).
      const waited = await prepare("bringing in awaited dependencies", () =>
        this.takeWaited(project, card, worktree),
      );
      if (waited) first = `${first}\n\n${waited}`;
      // A conflict or a cancelled CI says nothing against the change: it is not implemented again.
      let report =
        cause === "conflict" || cause === "ci_cancelled" || cause === "ci_infrastructure"
          ? (resolution ?? unchangedReport(cause, defaultBranch))
          : await this.converse(project, card, fang.id, worktree, first);
      // A fresh session that replaced the interrupted one never got through a turn: every way to resume failed.
      const resumeFailed = this.freshened.delete(fang.id) && report?.status === "blocked";
      if (!report || this.cancelledWhy(project, card)) return await cancelled();
      // On a blocked report, `blocks` says its findings come before the card (FIX-218).
      const stopBlocks = report.status === "blocked" ? report.blocks : undefined;
      const filed = await this.followUp(project, card, report.findings, fang.id, worktree, work, stopBlocks);
      const documented = await this.fixDocDrift(project, card, fang.id, worktree, work, report);
      if (!documented || this.cancelledWhy(project, card)) return await cancelled();
      report = documented;
      if (report.status === "blocked" && this.blockCause(report) === "fang_blocked") {
        const waiting = await this.waitInstead(project, card, fang.id, worktree, report, filed);
        if (waiting) return waiting;
      }
      if (report.status === "blocked")
        return await this.stop(
          project,
          card,
          fang.id,
          worktree,
          resumeFailed
            ? `boros could not resume this card after a restart: its agent session could not be resumed and a fresh session in its worktree failed too (${report.summary}). Its branch is kept.`
            : report.summary,
          this.blockCause(report),
          [],
          "",
          resumeFailed ? "every resume path failed after a restart" : undefined,
        );
      // A sweep card's items are settled from the report and the fang's own commits, one per item (HEART-125).
      let swept = implemented(cause) ? await this.settleSweep(project, card, report, worktree, work) : [];

      // The pull request waits until the work is proven (HEART-115): each turn of this loop commits what the fang did,
      // brings it onto the default branch, holds it to the write scope and checks its proof.
      let proof = "";
      // A report the heart wrote, or a resolution alone, implemented nothing: there is nothing new to prove.
      const implementing = implemented(cause);
      // A conflict or cancelled-CI retry can reach review without ever sending a turn to supervise.
      const waitBeforeReview = <T>(step: string, go: () => Promise<T>) =>
        entry && preparingRuns.has(entry) ? this.waitBeforeTurn(project, fang.id, step, go) : go();
      let commitMessage = report.commitMessage ?? `${card.type}(${card.id}): ${card.title}`;
      let changed: string[] = [];
      /** Files the heart restored to sibling pieces (FIX-222): their deletion is not the fang's. */
      const heartRestored = new Set<string>();
      for (let asked = 0; ; asked++) {
        // Enforce the write scope: the fang may only change files inside the card's scope (safety rule).
        await prepare("committing the retry branch before integration", () => wt.commitAll(commitMessage));
        // Early integration (ADR 0062): the pull request opens on the current default branch, its conflicts resolved
        // by this fang. Before the scope check, so a resolution is held to the write scope too. A squash loses the
        // heart's lessons commits: keep their diffs first.
        if (start.resumed && heartLessonDiffs.length === 0)
          heartLessonDiffs = await prepare("reading earlier lesson commits", () =>
            lessonDiffs(wt, card.id, base),
          );
        const integrated = await this.integrate(project, card, fang.id, worktree, {
          base,
          defaultBranch,
          hasRemote,
        });
        if (integrated.kind === "stopped") return integrated.outcome;
        const readChanges = () => prepare("reading the retry branch changes", () => wt.changedFiles(work));
        changed = await readChanges();
        // The docs that mention what the diff changed are part of the card (BRAIN-6).
        card = (
          await prepare("checking documentation scope", () =>
            this.widenForDocs(project, card, worktree, work),
          )
        ).card;
        const inScope = scopeMatcher(card);
        // Lessons the heart committed to this branch, before they left card branches, are not the fang's changes.
        const heartLessons =
          start.resumed &&
          changed.includes(LESSONS_FILE) &&
          (await prepare("checking the changes to lessons", () =>
            branchHasOnlyHeartLessons(wt, card.id, work, heartLessonDiffs),
          ));
        let outside = changed.filter((f) => !inScope(f) && !(heartLessons && f === LESSONS_FILE));
        // Files the card's sibling pieces own go back to the merge base (FIX-222): they are their work, not a stop.
        const restored =
          outside.length > 0
            ? await prepare("restoring sibling cards' files", () =>
                this.restoreSiblingFiles(project, card, fang.id, worktree, work, outside),
              )
            : [];
        if (restored.length > 0) {
          changed = await readChanges();
          outside = outside.filter((f) => !restored.includes(f));
          for (const f of restored) heartRestored.add(f);
        }
        if (outside.length > 0) {
          // Held only by running cards' scopes: wait for them to end, then widen and go on (FIX-222).
          const waited = await waitBeforeReview("waiting for overlapping write scopes", () =>
            this.waitForOverlap(project, card, fang.id, worktree, outside),
          );
          if (waited.kind === "cancelled" || this.cancelledWhy(project, card)) return await cancelled();
          if (waited.kind === "widened") {
            card = waited.card;
            continue;
          }
          return await this.stop(
            project,
            card,
            fang.id,
            worktree,
            `Changed files outside the write scope: ${outside.join(", ")}`,
            "out_of_scope",
            outside,
          );
        }
        // Work an earlier run added on this branch is never deleted unless the card says so (boros#1299): such a run
        // stops naming the files instead of going to review.
        const lost = await deletedBranchWork(wt, startSha, work, card, heartRestored);
        if (lost.length > 0) {
          // The kept branch gets them back, so the retry starts from the earlier work, not from its deletion.
          await wt.run("checkout", startSha, "--", ...lost.map((f) => `:(literal)${f}`));
          return await this.stop(
            project,
            card,
            fang.id,
            worktree,
            `This run deleted files an earlier run added on this branch, and the card does not say to delete them: ${lost.join(", ")}. boros put them back on the branch; build on that work instead of removing it.`,
            "deleted_work",
          );
        }
        // A sweep card whose items all ended without a fix (obsolete, promoted, failed) has nothing to merge.
        if (changed.length === 0 && swept.length > 0 && !swept.some((r) => r.result === "fixed"))
          return await this.sweptNothing(project, card, fang.id, worktree, work);
        if (changed.length === 0) {
          const evidence = implementing ? claimedEvidence(card.acceptance, report.alreadyDone) : null;
          let why = "No changes were produced.";
          if (evidence) {
            const rejected = await this.checkAlreadyDone(
              project,
              card,
              risk,
              worktree,
              `${brief}\n\n${CLAIM_CHECK}`,
              evidence,
            );
            if (this.cancelledWhy(project, card)) return await cancelled();
            if (rejected === null) {
              // The default branch holds the work: the worktree has nothing to keep.
              merged = true;
              return await this.finishAlreadyDone(project, card, fang.id, report, evidence);
            }
            why = `${why} The fang said the card is already satisfied, but the check did not confirm it:\n${rejected}`;
          }
          return await this.stop(project, card, fang.id, worktree, why, "no_changes");
        }
        if (!implementing) break;
        const proven = await this.proveWork(project, card, fang.id, worktree, report);
        if (this.cancelledWhy(project, card)) return await cancelled();
        if (proven.missing.length === 0) {
          proof = proofSection(card.acceptance, proven.entries);
          break;
        }
        const message = proofMessage(proven.missing, []);
        if (asked >= s.quality.cardFailureLimit)
          return await this.stop(
            project,
            card,
            fang.id,
            worktree,
            `The work is still not proven after ${asked} messages to the fang:\n${proven.missing.join("\n")}`,
            "fang_blocked",
          );
        let next = await this.converse(project, card, fang.id, worktree, message);
        if (!next || this.cancelledWhy(project, card)) return await cancelled();
        const found = await this.followUp(
          project,
          card,
          next.findings,
          fang.id,
          worktree,
          work,
          next.status === "blocked" ? next.blocks : undefined,
        );
        const fixed = await this.fixDocDrift(project, card, fang.id, worktree, work, next);
        if (!fixed || this.cancelledWhy(project, card)) return await cancelled();
        next = fixed;
        if (next.status === "blocked") {
          const waiting =
            this.blockCause(next) === "fang_blocked"
              ? await this.waitInstead(project, card, fang.id, worktree, next, found)
              : null;
          return (
            waiting ??
            (await this.stop(project, card, fang.id, worktree, next.summary, this.blockCause(next)))
          );
        }
        if (next.sweep !== undefined) swept = await this.settleSweep(project, card, next, worktree, work);
        // The first report describes the change; the later one adds to it and replaces its map.
        report = {
          ...report,
          decisions: [...new Set([...report.decisions, ...next.decisions])],
          lessons: [...report.lessons, ...next.lessons],
          criteria: next.criteria ?? report.criteria,
        };
        commitMessage = next.commitMessage ?? `fix(${card.id}): prove the acceptance criteria`;
      }
      // Only a report whose work stands: a card stopped for its scope keeps no decisions.
      await this.recordDecisions(project, card, report, fang.id);
      this.keepLessons(project, card, report);

      // CI only runs again on a new commit, also when the retry changed nothing.
      if (start.resumed && (await prepare("checking the retry branch HEAD", () => wt.head())) === startSha)
        await prepare("creating the empty commit to restart CI", () =>
          wt.run("commit", "--allow-empty", "-m", `chore(${card.id}): retry`),
        );

      // A fang may rebase the card's branch on the default branch (e.g. to resolve a conflict on a retry).
      // GitHub unreachable (boros#695): the finished card waits in the local merge queue, nothing is pushed.
      if (hasRemote && this.offline()) this.queueLocally(card, branch);
      if (hasRemote)
        await waitBeforeReview("waiting in the local merge queue", () => this.awaitQueueTurn(project, card));
      if (hasRemote) await prepare("pushing the retry branch", () => wt.push(branch, { rewritten: true }));
      const open = {
        branch,
        base: defaultBranch,
        title: pullRequestTitle(card),
        body: [
          prBody(
            project,
            card,
            report,
            references,
            this.d.decisions?.assumptions(project.slug, card.id) ?? [],
          ),
          this.sweeps?.checklist(
            project.slug,
            card,
            await prepare("reading the retry commits", () => branchCommits(wt, work)),
          ) ?? "",
          proof,
        ]
          .filter((x) => x !== "")
          .join("\n\n"),
      };
      const pr = await prepare("opening the retry pull request", (signal) =>
        this.pullRequest(project, card, git, start, open, signal),
      );
      this.localQueue().opened(project.slug, card.id);
      this.d.notify("card.pr_opened", `${card.id}: PR opened`, pr.url, `/p/${project.slug}`);
      // Bounded like every preparation step: a write that never returns stops the run, which is retried.
      await prepare("moving the card to review", () => this.d.setCardStatus(project, card, "review"));

      if (entry) preparingRuns.delete(entry);
      const reviewed = await this.reviewRounds({
        project,
        card,
        risk,
        worktree,
        base: work,
        branch,
        hasRemote,
        fang: fang.id,
        references,
        pr: pr.number,
        push: true,
        integrate: { base, defaultBranch },
        proof,
        // The heart's lint and typecheck run beside the review, not before the pull request (HEART-170).
        quickChecks: (checked) => this.quickCheck(project, fang.id, worktree, checked),
        changed,
      });
      if (reviewed.kind === "stopped") return reviewed.outcome;
      const rounds = reviewed.rounds;
      report = reviewed.report ?? report;

      const firstPass = !retry && rounds === 1 && !this.escalated.has(fang.id);
      this.escalated.delete(fang.id);
      // Only an irreversible step waits for the user (boros#156), whatever the card's risk. It holds no agent slot
      // while it waits, and joins the merge queue once approved (FIX-57).
      const step = await this.irreversibleStep(card, wt, work);
      if (step !== null) {
        const approval = await this.waitForApproval(project, card, {
          step,
          git,
          worktree: wt,
          base: work,
          branch,
          pr,
        });
        if (approval.kind === "dropped")
          return await this.dropToReady(project, card, fang.id, approval.reason);
      }
      const outcome = await this.swallow({
        project,
        card,
        risk,
        git,
        worktree,
        branch,
        base,
        defaultBranch,
        hasRemote,
        pr,
        fang: fang.id,
        report,
        firstPass,
        windowStart,
        cause,
        fix: { references },
      });
      // The merge ran its course: an approval is only kept across a crash.
      this.forgetApproval(project.slug, card.id);
      merged = outcome === "merged";
      return outcome;
    } catch (e) {
      if (e instanceof PreTurnStall) {
        preparationStalled = true;
        const fang = this.active.get(`${project.slug}/${card.id}`)?.fang ?? null;
        if (this.cancelledWhy(project, card))
          return await this.cancelled(project, card, fang, worktree, true);
        return await this.stop(project, card, fang, worktree, e.message, "stalled", [], "", undefined, true);
      }
      // Parked for a quota reset more than a day away, or offline: the run ends held, keeping its worktree.
      if (e instanceof QuotaParked || (await this.holdOffline(project, card, e)))
        this.heldRuns.add(`${project.slug}/${card.id}`);
      throw e;
    } finally {
      this.merging.delete(`${project.slug}/${card.id}`);
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      // A held card's worktree holds its work in progress: its next run continues in it. Any other unfinished card
      // keeps its worktree too, with its dependencies, for its next run.
      if (!this.heldRuns.has(`${project.slug}/${card.id}`)) {
        // Its run is over (merged, failed or stopped): it leaves the local merge queue (boros#695).
        this.localQueue().leave(project.slug, card.id);
        // Merged work is on the default branch; anything else is kept before the worktree goes.
        const message = `wip(${card.id}): kept at the end of its run`;
        if (startedWorktree && !preparationStalled)
          await (merged
            ? git.removeWorktree(worktree)
            : this.cancelledWhy(project, card) && !this.abortedWhy(project.slug, card.id)
              ? this.releaseWorktree(project, card, git, worktree, message)
              : this.restWorktree(project, card, git, worktree, message)
          ).catch((e: unknown) =>
            this.d.notify("heart.problem", `Could not tidy up ${card.id}'s worktree`, errorText(e)),
          );
      }
    }
  }

  /**
   * A second, independent session checks an "already satisfied" claim against the code (the review verifier). Null when
   * it confirms every criterion; otherwise why not. No readable answer confirms nothing.
   */
  async checkAlreadyDone(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    brief: string,
    evidence: string[],
  ): Promise<string | null> {
    // A criterion the merge gate proves ("CI is green") is never put to the verifier (FIX-239).
    const claims = card.acceptance.flatMap((criterion, i) =>
      provenByMergeGate(criterion)
        ? []
        : [
            {
              severity: "blocking" as const,
              summary: `Criterion ${i + 1} already holds: ${criterion}`,
              evidence: evidence[i] ?? "",
            },
          ],
    );
    const numbers = card.acceptance.flatMap((criterion, i) => (provenByMergeGate(criterion) ? [] : [i + 1]));
    const session = this.d.sessions.start({
      project: project.slug,
      kind: "chew",
      role: "chew",
      risk,
      title: `Check that ${card.id} is already done`,
      cardId: card.id,
      cwd: worktree,
      level: "investigator",
      instructions: this.d.instructions.verify(brief, "", verifierList(claims)),
      readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.preyDir],
      skillDirs: [],
      allowWebSearch: false,
    });
    try {
      const turn = await this.sendHeld(
        project,
        card,
        session.id,
        "Verify the claims now. Finish with the boros-verification block.",
      );
      const answers = turn.isError ? null : parseVerification(turn.text);
      if (!answers) return "The check gave no readable answer.";
      const rejected = claims.flatMap((_, i) => {
        const answer = answers.findings.find((a) => a.finding === i + 1);
        if (answer?.confirmed) return [];
        return [`- Criterion ${numbers[i]}: ${answer?.why || "not confirmed"}`];
      });
      return rejected.length === 0 ? null : rejected.join("\n");
    } finally {
      this.d.sessions.end(session.id);
    }
  }

  /** Mark a card done whose goal the default branch already meets: the evidence on its issue, no pull request. */
  async finishAlreadyDone(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    report: FangReport,
    evidence: string[],
  ): Promise<Outcome> {
    const quoted = card.acceptance
      .map((criterion, i) => `${i + 1}. ${criterion}\n   > ${(evidence[i] ?? "").replace(/\n/g, "\n   > ")}`)
      .join("\n");
    await this.d.backend.comment(
      project,
      card,
      `### boros marks this card done: already satisfied\n\nThe run changed nothing: the default branch already meets every acceptance criterion, as a separate session confirmed. No pull request is opened.\n\n${quoted}`,
    );
    // A pull request an earlier run left open has nothing left to merge.
    await this.d.backend
      .closePullRequests(project, card, `Closed: card ${card.id} is already satisfied.`)
      .catch((e: unknown) =>
        this.d.notify("heart.problem", `Could not close ${card.id}'s pull request`, errorText(e)),
      );
    await this.recordDecisions(project, card, report, sessionId);
    this.keepLessons(project, card, report);
    this.attempts.note(
      project.slug,
      card.id,
      "merged",
      "Already satisfied: the default branch met every criterion, so nothing was merged.",
    );
    await this.d.setCardStatus(project, card, "done", { merged: false });
    this.saveRetry(project.slug, card.id, null);
    this.forgetApproval(project.slug, card.id);
    this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
    this.d.tell(project.slug, sessionId, "Card done: already satisfied.");
    this.d.sessions.end(sessionId);
    this.d.notify(
      "card.finished",
      `${card.id} done`,
      `Already satisfied: ${card.title}`,
      `/p/${project.slug}`,
    );
    return "merged";
  }

  keepLessons(this: CardRunner, project: Project, card: Card, report: FangReport): void {
    const lessons = report.lessons.filter((l) => l.scope === "project").map((l) => l.text);
    this.d.recordLessons(project, card, lessons);
  }

  /**
   * A kill switch aborted the run (HEART-36): the card goes back to Ready. Its work is kept on its branch and its
   * worktree stays for its next run (execute rests it), which starts once the kill switch is released.
   */
  async aborted(this: CardRunner, project: Project, card: Card, sessionId: string | null): Promise<Outcome> {
    const why = this.abortedWhy(project.slug, card.id) ?? "kill switch engaged";
    // Kept on its branch, where its next run continues; the worktree stays too.
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    const kept = await this.keepStopped(
      project,
      card,
      worktree,
      `wip(${card.id}): stopped by the kill switch`,
    );
    if (sessionId) {
      this.d.tell(
        project.slug,
        sessionId,
        `Stopped: ${why}. Back to Ready; its next run continues on its branch once the kill switch is released.`,
      );
      this.d.sessions.end(sessionId);
    }
    this.attempts.note(project.slug, card.id, "returned", `Stopped by the kill switch: ${why}`);
    // A courtesy: the global kill switch refuses every GitHub comment.
    await this.d.backend
      .comment(
        project,
        card,
        `### boros stopped this card: kill switch\n\n${why}\n\nIt is back in Ready and continues on its branch once the kill switch is released.${kept ? `\n\n${kept}` : ""}`,
      )
      .catch(() => {});
    await this.d.setCardStatus(project, this.current(project, card), "ready");
    return "dropped";
  }

  /** The card was cancelled (by the user, or by the head with the user's confirmation). */
  /**
   * Settle a sweep card's items from its fang's report and the commits on its branch since `work` (HEART-125); empty
   * for any other card. A refused commit request must stop before commitAll can combine unrelated items.
   */
  async settleSweep(
    this: CardRunner,
    project: Project,
    card: Card,
    report: FangReport,
    worktree: string,
    work: string,
  ): Promise<ItemResult[]> {
    if (!this.sweeps) return [];
    try {
      return await this.sweeps.settleReport(
        project,
        card,
        report,
        await branchCommits(new Git(worktree), work),
        worktree,
      );
    } catch (e) {
      if (report.sweep?.some((entry) => entry && typeof entry === "object" && "hunks" in entry)) throw e;
      this.d.notify("heart.problem", `Could not settle ${card.id}'s sweep items`, errorText(e));
      return [];
    }
  }

  /** A sweep card none of whose items needed a fix ends cancelled, its checklist saying why each item ended. */
  async sweptNothing(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    work: string,
  ): Promise<Outcome> {
    const list =
      this.sweeps?.checklist(project.slug, card, await branchCommits(new Git(worktree), work)) ?? "";
    this.saveRetry(project.slug, card.id, null);
    this.attempts.note(project.slug, card.id, "cancelled", "No item of this sweep card needed a fix.");
    await this.d.setCardStatus(project, card, "cancelled");
    await this.d.backend
      .comment(
        project,
        card,
        `### Nothing left to sweep

No item of this sweep card needed a fix.

${list}`,
      )
      .catch((e: unknown) => this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)));
    this.d.tell(project.slug, sessionId, "No item needed a fix: the sweep card ends without a pull request.");
    this.d.sessions.end(sessionId);
    return "cancelled";
  }

  async cancelled(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string | null,
    worktree: string,
    /** A timed-out preparation: nothing supervises the run, so its writes are bounded and its worktree is left alone. */
    preparationStalled = false,
  ): Promise<Outcome> {
    // A kill switch's abort ends in Ready, not Cancelled (HEART-36).
    if (this.abortedWhy(project.slug, card.id)) return this.aborted(project, card, sessionId);
    const why = this.cancelledWhy(project, card) ?? "The user cancelled it.";
    // Keep the fang's work on its branch: the worktree is removed next.
    const kept = preparationStalled
      ? ""
      : await this.keepStopped(project, card, worktree, `wip(${card.id}): cancelled`);
    this.saveRetry(project.slug, card.id, null);
    this.d.db.kvSet(ciLogKey(project.slug, card.id), "");
    this.attempts.note(project.slug, card.id, "cancelled", why);
    const status = this.d.setCardStatus(project, card, "cancelled");
    const comment = `### boros cancelled this card\n\n${why}${kept ? `\n\n${kept}` : ""}`;
    if (preparationStalled) {
      // A stalled preparation may hold the serial GitHub queue: the write can wait behind it, so the run is released
      // after a short wait and the write lands when the queue moves.
      void status
        .then(() => this.d.backend.comment(project, card, comment))
        .catch((e: unknown) =>
          this.d.notify("heart.problem", `Could not cancel ${card.id} after its stall`, errorText(e)),
        );
      const landed = await Promise.race([
        status.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((r) => setTimeout(() => r(false), STALL_STATUS_WAIT_MS).unref()),
      ]);
      if (!landed && sessionId)
        this.d.tell(
          project.slug,
          sessionId,
          "Preparing the fang turn: cancelling the card is waiting on GitHub; the run is released and the cancellation lands once it does.",
        );
    } else {
      await status;
      await this.d.backend.comment(project, card, comment);
    }
    if (sessionId) {
      this.d.tell(project.slug, sessionId, `Card cancelled: ${why}`);
      this.d.sessions.end(sessionId);
    }
    return "cancelled";
  }

  /**
   * The scope widening of an out-of-scope stop, bounded like every pre-turn step. When it outlives the bound its late
   * result must not replace the stalled stop's record: that would drop the retry the stall armed, so it is put back.
   */
  async widenInBound(
    this: CardRunner,
    project: Project,
    card: Card,
    outside: string[],
    why: string,
  ): Promise<RecoveryPlan | null> {
    const key = `${project.slug}/${card.id}`;
    let abandoned = false;
    try {
      return await this.prepareTurn(project, card, "widening the write scope", async () => {
        const plan = await this.planScopeRecovery(project, card, outside, why);
        const stall = abandoned ? stalledStops.get(key) : undefined;
        if (stall) this.d.recovery?.record(project.slug, card.id, "stalled", stall.why, stall.plan);
        return plan;
      });
    } catch (e) {
      if (e instanceof PreTurnStall) {
        abandoned = true;
        stalledStops.delete(key);
      }
      throw e;
    }
  }

  async stop(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string | null,
    worktree: string,
    why: string,
    cause: BlockCause,
    outside: string[] = [],
    /** More for the issue comment only, such as a log: too long for the reason. */
    appendix = "",
    /** Why the card goes to the digest at once, without the automatic retry its cause may have left. */
    digest?: string,
    /** Leave a timed-out preparation's worktree for the next run to recover. */
    preparationStalled = false,
  ): Promise<Outcome> {
    const kept = preparationStalled
      ? ""
      : await this.prepareTurn(project, card, "keeping the work before stopping", () =>
          this.keepStopped(project, card, worktree, `wip(${card.id}): blocked`),
        );
    // Preserve the remedy that was under way when preparation stalled.
    if (!preparationStalled) this.saveRetry(project.slug, card.id, null);
    const plan =
      digest !== undefined
        ? this.digestRecovery(project, card, cause, why, digest)
        : cause === "out_of_scope"
          ? await this.widenInBound(project, card, outside, why)
          : this.planRecovery(project, card, cause, why);
    if (preparationStalled && plan) stalledStops.set(`${project.slug}/${card.id}`, { why, plan });
    this.attempts.note(project.slug, card.id, stopOutcome(cause), why);
    const status = this.d.setCardStatus(project, card, "blocked");
    // Before the first fang turn nothing supervises the run, so its writes are bounded as well (not only after a stall).
    const run = this.active.get(`${project.slug}/${card.id}`);
    const bounded = preparationStalled || (run !== undefined && preparingRuns.has(run));
    // A stalled preparation may hold the serial GitHub queue, so the write can wait behind it: let the run go
    // after a short wait. The retry may fall due before the card reads as blocked and be dropped then, so once the
    // write lands late the retry is armed again, due at once and without spending another attempt.
    if (bounded) {
      let late = false;
      void status
        .then(() => {
          // Only a stop that planned a retry is armed again, and its attempt stays counted.
          if (late && plan?.kind === "retry") this.d.recovery?.rearm(project.slug, card.id, cause);
        })
        .catch((e: unknown) =>
          this.d.notify("heart.problem", `Could not block ${card.id} after its stall`, errorText(e)),
        );
      const landed = await Promise.race([
        status.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((r) => setTimeout(() => r(false), STALL_STATUS_WAIT_MS).unref()),
      ]);
      late = true;
      if (!landed && sessionId)
        this.d.tell(
          project.slug,
          sessionId,
          "Preparing the fang turn: marking the card blocked is waiting on GitHub; the run is released and the retry follows once it lands.",
        );
    } else await status;
    // The handoff lives on the issue, where the next run (or a person) will look.
    const comment = [stopComment(cause, why, plan), kept].filter((x) => x !== "").join("\n\n");
    const posted = this.d.backend.comment(project, card, appendix ? `${comment}\n\n${appendix}` : comment);
    // A due retry cannot start while this run holds its slot. The stop is already recorded on the card.
    if (bounded)
      void posted.catch((e: unknown) =>
        this.d.notify("heart.problem", `Could not comment on ${card.id}'s stall`, errorText(e)),
      );
    else await posted;
    // Kept in the chat too, so the head's status file shows why the card stopped.
    if (sessionId) {
      this.d.tell(project.slug, sessionId, `${STOPPED}${why}`);
      if (kept) this.d.tell(project.slug, sessionId, kept);
      this.d.sessions.end(sessionId);
    }
    const body = [why.slice(0, 200), kept].filter((x) => x !== "").join("\n");
    this.d.notify("card.blocked", `${card.id} blocked`, body, `/p/${project.slug}`);
    return "blocked";
  }
}
