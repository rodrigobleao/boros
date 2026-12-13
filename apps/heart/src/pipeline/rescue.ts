import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type Card,
  type CardStatus,
  closesCardIssue,
  type EventName,
  type Project,
  pullRequestTitle,
} from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import type { CardIds } from "../db/card-ids";
import type { Db } from "../db/database";
import { Git, keptRef } from "../git";
import { worktreeFolder } from "../provisioning/worktrees";
import { parseScope } from "../scheduler/scope";
import type { Instructions } from "../sessions/instructions";
import type { SessionManager } from "../sessions/manager";
import type { CardRunner } from "./runner";
import { bringUpToDate } from "./runner/merging";
import { errorText } from "./runner/support";

/** A rescue in progress: one per project at a time. */
export interface ActiveRescue {
  project: string;
  card: Card;
  sessionId: string;
  worktree: string;
  branch: string;
  base: string;
  defaultBranch: string;
  hasRemote: boolean;
  pr: { number: number; url: string } | null;
  shipping: boolean;
}

export type ShipOutcome = "merged" | "changes_requested" | "ci_failed" | "conflict";

export interface RescueDeps {
  cardIds: CardIds;
  db: Db;
  backend: CardsBackend;
  sessions: SessionManager;
  runner: CardRunner;
  instructions: Instructions;
  worktreesDir: string;
  logsDir: string;
  cards: (project: Project) => Promise<Card[]>;
  setCardStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  tell: (project: string, sessionId: string, text: string) => void;
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
  merged: (project: Project) => void;
  now: () => Date;
}

/**
 * Rescue sessions (ADR 0014): when the card flow itself is broken, or a fix cannot wait, the user starts with Face
 * ID an interactive agent in its own worktree and talks to it directly. It runs in the executor sandbox, without a
 * card's scope or budget. Shipping goes through the same gates as any card: pull request, review, green CI, one
 * merge at a time. Each rescue is recorded as a high-risk card (`RESCUE-N`) on the board.
 */
export class RescueService {
  private active = new Map<string, ActiveRescue>();

  constructor(private readonly d: RescueDeps) {}

  get(project: string): ActiveRescue | null {
    return this.active.get(project) ?? null;
  }

  isActive(): boolean {
    return this.active.size > 0;
  }

  async start(project: Project, goal: string): Promise<ActiveRescue> {
    const existing = this.active.get(project.slug);
    if (existing) return existing;
    const [repo] = project.repos;
    if (!repo) throw new Error(`project ${project.slug} has no repository`);

    const cards = await this.d.cards(project);
    const [id = ""] = this.d.cardIds.assign(
      project.slug,
      cards.map((c) => c.id),
      ["RESCUE-?"],
    );
    const firstLine = goal.trim().split("\n")[0]?.slice(0, 80) || "fix";
    const card = await this.d.backend.createCard(project, {
      id,
      title: `Rescue: ${firstLine}`,
      project: project.slug,
      repo: repo.name,
      type: "fix",
      risk: "high",
      status: "in_progress",
      version: "rescue",
      priorityCritical: true,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: ["**"],
      tokenBudget: 1_000_000,
      acceptance: ["The user shipped it; the review approved it and CI is green."],
      references: [],
      createdAt: this.d.now().toISOString(),
    });

    const git = new Git(repo.path);
    const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
    if (hasRemote) await git.tryRun("fetch", "origin");
    const defaultBranch = await git.defaultBranch();
    const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;
    const branch = `fix/${card.id}-rescue`;
    const worktree = join(this.d.worktreesDir, project.slug, worktreeFolder(card.id));
    await git.addWorktree(worktree, branch, base);
    // The whole repository may change: no card of it starts while the rescue is open.
    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify([parseScope("**", repo.name)]),
      this.d.now().toISOString(),
    );

    const session = this.d.sessions.start({
      project: project.slug,
      kind: "rescue",
      // A rescue is high-risk work: it runs on what the settings give high-risk fangs.
      role: "fang",
      risk: "high",
      title: `${card.id} ${card.title}`,
      cardId: card.id,
      cwd: worktree,
      level: "executor",
      instructions: this.d.instructions.rescue(project, goal, this.d.logsDir),
      readDirs: project.repos.filter((r) => r.name !== repo.name).map((r) => r.path),
      skillDirs: [],
      allowWebSearch: true,
    });
    const rescue: ActiveRescue = {
      project: project.slug,
      card,
      sessionId: session.id,
      worktree,
      branch,
      base,
      defaultBranch,
      hasRemote,
      pr: null,
      shipping: false,
    };
    this.active.set(project.slug, rescue);
    void this.d.sessions.send(session.id, goal).catch(() => {});
    return rescue;
  }

  /**
   * Commit, open (or update) the pull request, review, wait for CI and merge. A review that asks for changes goes
   * back to the agent and the rescue stays open; the user ships again.
   */
  async ship(project: Project): Promise<ShipOutcome> {
    const r = this.active.get(project.slug);
    if (!r) throw new Error("no rescue is open in this project");
    if (r.shipping) throw new Error("this rescue is already shipping");
    if (this.d.sessions.get(r.sessionId)?.state === "running")
      throw new Error("the agent is still working: wait for it to finish its turn, then ship");
    r.shipping = true;
    try {
      const wt = new Git(r.worktree);
      await wt.commitAll(`fix(${r.card.id}): ${r.card.title.replace(/^Rescue: /, "")}`);
      const changed = await wt.changedFiles(r.base);
      if (changed.length === 0) throw new Error("there is nothing to ship: no file changed");
      if (r.hasRemote) await wt.run("push", "--force-with-lease", "-u", "origin", r.branch);
      if (!r.pr) {
        r.pr = await this.d.backend.openPullRequest(
          project,
          r.card,
          r.branch,
          r.defaultBranch,
          pullRequestTitle({ type: "fix", title: r.card.title }),
          [
            closesCardIssue(project, r.card),
            "Rescue session started and shipped by the user (ADR 0014).",
            `Changed: ${changed.join(", ")}`,
          ]
            .filter((x) => x !== null)
            .join("\n\n"),
        );
      }
      this.d.tell(r.project, r.sessionId, `Shipping: pull request ${r.pr.url}. The review is running.`);
      await this.d.setCardStatus(project, r.card, "review");

      const brief = `# ${r.card.id} ${r.card.title}\n\nA rescue: the user directed this change in a chat. Review it like any high-risk change. Changed files: ${changed.join(", ")}`;
      const verdict = await this.d.runner.review(project, r.card, "high", r.worktree, r.base, brief);
      if (verdict.verdict !== "approve") {
        await this.d.setCardStatus(project, r.card, "in_progress");
        const findings = verdict.findings.map((f, i) => `${i + 1}. ${f}`).join("\n");
        this.d.tell(r.project, r.sessionId, `The review asked for changes:\n${findings}`);
        void this.d.sessions
          .send(
            r.sessionId,
            `The review asked for changes. Fix every finding, run the checks, then tell the user to ship again:\n${findings}`,
            "heart",
          )
          .catch(() => {});
        return "changes_requested";
      }

      const outcome = await this.d.mergeLock(async () => {
        if (r.hasRemote) {
          await wt.tryRun("fetch", "origin");
          // New migrations take their numbers now, after those already merged (FIX-108, ADR 0057).
          const title = `fix(${r.card.id}): ${r.card.title}`;
          if (!(await bringUpToDate(wt, r.worktree, r.base, title)).ok) return "conflict" as const;
          await wt.run("push", "--force-with-lease", "origin", r.branch);
        }
        const checks = await this.d.runner.waitForChecks(project, r.card, r.branch);
        if (checks === "failure" || checks === "cancelled") return "ci_failed" as const;
        await this.d.backend.merge(
          project,
          r.card,
          (r.pr as { number: number }).number,
          `fix(${r.card.id}): ${r.card.title}`,
        );
        return "merged" as const;
      });
      if (outcome !== "merged") {
        await this.d.setCardStatus(project, r.card, "in_progress");
        const why =
          outcome === "conflict"
            ? `The branch conflicts with ${r.defaultBranch}: rebase it and resolve the conflicts, then tell the user to ship again.`
            : "CI failed on the pull request: find out why, fix it, then tell the user to ship again.";
        this.d.tell(r.project, r.sessionId, why);
        void this.d.sessions.send(r.sessionId, why, "heart").catch(() => {});
        return outcome;
      }

      await this.d.setCardStatus(project, r.card, "done");
      await this.d.backend.comment(
        project,
        r.card,
        `### boros rescue merged\n\n- PR: ${r.pr.url}\n- Changed: ${changed.join(", ")}`,
      );
      this.d.tell(r.project, r.sessionId, `Merged: ${r.pr.url}`);
      this.d.notify("card.finished", `${r.card.id} merged`, r.card.title, `/p/${project.slug}`);
      await this.close(project, r);
      this.d.merged(project);
      return "merged";
    } finally {
      r.shipping = false;
    }
  }

  /**
   * Close without shipping: the card is cancelled and the work is kept (see Git.keepWork). Work that cannot be kept
   * leaves its worktree in place, and the user is told where it is.
   */
  async abort(project: Project): Promise<void> {
    const r = this.active.get(project.slug);
    if (!r) throw new Error("no rescue is open in this project");
    if (r.shipping) throw new Error("this rescue is shipping: wait for it to finish");
    const wt = new Git(r.worktree);
    let note = "";
    let keepWorktree = false;
    try {
      // A worktree that is gone holds no work.
      if (existsSync(r.worktree) && (await wt.keepWork(`wip(${r.card.id}): rescue closed`, r.branch))) {
        const ref = keptRef(r.branch);
        const snapshot = (await wt.tryRun("rev-parse", "--verify", "--quiet", ref)).ok;
        note = `The work was kept on ${snapshot ? `ref \`${ref}\`` : `branch \`${r.branch}\``}.`;
      }
    } catch (e) {
      keepWorktree = true;
      note = `The work could not be kept, so its worktree \`${r.worktree}\` was not removed.`;
      this.d.notify(
        "heart.problem",
        `Could not keep ${r.card.id}'s work`,
        `Its worktree ${r.worktree} is not removed: ${errorText(e)}`.slice(0, 500),
      );
    }
    await this.d.setCardStatus(project, r.card, "cancelled");
    await this.d.backend.comment(
      project,
      r.card,
      `### boros rescue closed without shipping${note ? `\n\n${note}` : ""}`,
    );
    this.d.tell(r.project, r.sessionId, "Rescue closed without shipping.");
    await this.close(project, r, keepWorktree);
  }

  private async close(project: Project, r: ActiveRescue, keepWorktree = false): Promise<void> {
    this.active.delete(project.slug);
    this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, r.card.id);
    this.d.sessions.end(r.sessionId);
    const repo = project.repos.find((x) => x.name === r.card.repo);
    if (repo && !keepWorktree) await new Git(repo.path).removeWorktree(r.worktree).catch(() => {});
  }
}
