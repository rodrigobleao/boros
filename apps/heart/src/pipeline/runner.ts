import { join } from "node:path";
import { branchName, type Card, type CardStatus, type EventName, type Project } from "@boros/shared";
import picomatch from "picomatch";
import type { CardsBackend } from "../core/backend";
import type { Db } from "../db/database";
import { Git } from "../git";
import { cardBrief } from "../project/brief";
import { appendLessons, LESSONS_FILE } from "../project/lessons";
import type { References } from "../project/references";
import { effectiveRisk, needsApproval } from "../scheduler/risk";
import { parseScope } from "../scheduler/scope";
import type { Instructions } from "../sessions/instructions";
import type { SessionManager } from "../sessions/manager";
import { type FangReport, type Lesson, parseFangReport, parseVerdict } from "../sessions/protocol";
import type { SettingsStore } from "../settings/store";

export type Outcome = "merged" | "awaiting_approval" | "blocked" | "needs_decision" | "cancelled";

export interface RunnerDeps {
  db: Db;
  backend: CardsBackend;
  sessions: SessionManager;
  settings: SettingsStore;
  instructions: Instructions;
  worktreesDir: string;
  references: References;
  catalogDir: string;
  /** General lessons become a proposal for the BOROS catalog (decision: lessons in two levels). */
  proposeToCatalog: (project: Project, card: Card, lessons: Lesson[]) => Promise<void>;
  /** Evidence for the catalog: the card merged, with the items its repository had adopted. */
  recordMerge: (project: Project, card: Card, repoPath: string, firstPass: boolean) => void;
  /** How long to wait for CI before merging. */
  checksTimeoutMs?: number;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  setCardStatus: (project: Project, card: Card, status: CardStatus) => Promise<void>;
  /** Merges are always one at a time (safety rule, not configurable). */
  mergeLock: <T>(fn: () => Promise<T>) => Promise<T>;
  windowPct: () => number | null;
}

/**
 * Runs one card end to end: worktree → fang (implement) → scope check → PR → chew (review) → merge or
 * approval. Escalations pause the card and wait for the user's answer in the fang tab.
 */
export class CardRunner {
  private replyWaiters = new Map<string, (text: string) => void>();
  private approvals = new Map<string, () => void>();
  /** Fang sessions that had to ask the user (not a first-pass card). */
  private escalated = new Set<string>();

  constructor(private readonly d: RunnerDeps) {}

  /** The UI routes a user message for a waiting fang here. Returns false if nobody waits for it. */
  deliverReply(sessionId: string, text: string): boolean {
    const w = this.replyWaiters.get(sessionId);
    if (!w) return false;
    this.replyWaiters.delete(sessionId);
    w(text);
    return true;
  }

  /** The user approved a high-risk merge (after biometric confirmation). */
  approve(project: string, cardId: string): boolean {
    const k = `${project}/${cardId}`;
    const fn = this.approvals.get(k);
    if (!fn) return false;
    this.approvals.delete(k);
    fn();
    return true;
  }

  pendingApprovals(): string[] {
    return [...this.approvals.keys()];
  }

  async run(project: Project, card: Card): Promise<Outcome> {
    const s = this.d.settings.get();
    const repo = project.repos.find((r) => r.name === card.repo);
    if (!repo) throw new Error(`unknown repo ${card.repo}`);
    const risk = effectiveRisk(card, project.slug);
    const git = new Git(repo.path);
    const branch = branchName(card);
    const worktree = join(this.d.worktreesDir, project.slug, card.id);
    const hasRemote = (await git.tryRun("remote", "get-url", "origin")).ok;
    if (hasRemote) await git.tryRun("fetch", "origin");
    const defaultBranch = await git.defaultBranch();
    const base = hasRemote ? `origin/${defaultBranch}` : defaultBranch;

    this.d.db.run(
      "INSERT OR REPLACE INTO leases (project, card_id, scopes, started_at) VALUES (?, ?, ?, ?)",
      project.slug,
      card.id,
      JSON.stringify(card.writeScope.map((w) => parseScope(w, card.repo))),
      new Date().toISOString(),
    );
    try {
      await this.d.setCardStatus(project, card, "in_progress");
      await git.addWorktree(worktree, branch, base);
      this.d.notify("card.started", `${card.id} started`, card.title, `/p/${project.slug}`);

      const references = await this.d.references.checkoutAll(card.references);
      const brief = cardBrief(project, { ...card, risk }, { references, catalogDir: this.d.catalogDir });
      const fang = this.d.sessions.start({
        project: project.slug,
        kind: "fang",
        role: "fang",
        risk,
        title: `${card.id} ${card.title}`,
        cardId: card.id,
        cwd: worktree,
        level: "executor",
        instructions: this.d.instructions.fang(brief),
        readDirs: [
          ...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path),
          ...references.map((r) => r.dir),
          this.d.catalogDir,
        ],
        skillDirs: [],
        allowWebSearch: false,
      });

      const windowStart = this.d.windowPct();
      let report = await this.converse(
        project,
        card,
        fang.id,
        "Implement this card now. Finish with the boros-report block.",
      );
      if (!report) return "cancelled";
      if (report.status === "blocked")
        return await this.stop(project, card, fang.id, "blocked", report.summary);

      // Enforce the write scope: the fang may only change files inside the card's scope (safety rule).
      const scopes = card.writeScope.map((w) => parseScope(w, card.repo)).filter((x) => x.repo === card.repo);
      const matchers = scopes.map((x) => picomatch(x.glob, { dot: true }));
      const wt = new Git(worktree);
      await wt.commitAll(report.commitMessage ?? `${card.type}(${card.id}): ${card.title}`);
      const changed = await wt.changedFiles(base);
      const outside = changed.filter((f) => !matchers.some((m) => m(f)));
      if (outside.length > 0) {
        return await this.stop(
          project,
          card,
          fang.id,
          "blocked",
          `Changed files outside the write scope: ${outside.join(", ")}`,
        );
      }
      if (changed.length === 0)
        return await this.stop(project, card, fang.id, "blocked", "No changes were produced.");

      // Project lessons travel in the card's own PR, in a standard rules file (heart-owned, outside the scope).
      const projectLessons = report.lessons.filter((l) => l.scope === "project").map((l) => l.text);
      if (appendLessons(worktree, card.id, projectLessons)) {
        await git.unionMerge(LESSONS_FILE);
        await wt.commitAll(`docs(${card.id}): lessons learned`);
      }

      if (hasRemote) await wt.push(branch);
      const pr = await this.d.backend.openPullRequest(
        project,
        card,
        branch,
        defaultBranch,
        `${card.type}(${card.id}): ${card.title}`,
        prBody(card, report, references),
      );
      this.d.notify("card.pr_opened", `${card.id}: PR opened`, pr.url, `/p/${project.slug}`);
      await this.d.setCardStatus(project, card, "review");

      // Review loop.
      let rounds = 0;
      for (let round = 1; ; round++) {
        rounds = round;
        const verdict = await this.review(project, card, risk, worktree, base, brief);
        if (verdict.verdict === "approve") break;
        if (round >= s.quality.maxReviewRounds) {
          return await this.stop(
            project,
            card,
            fang.id,
            "blocked",
            `Review still requests changes after ${round} rounds:\n${verdict.findings.join("\n")}`,
          );
        }
        this.d.notify(
          "card.review_changes",
          `${card.id}: review asked for changes`,
          verdict.findings.slice(0, 3).join("; "),
          `/p/${project.slug}`,
        );
        report = await this.converse(
          project,
          card,
          fang.id,
          `The review requested changes. Address every finding, then finish with the boros-report block:\n${verdict.findings.map((f, i) => `${i + 1}. ${f}`).join("\n")}`,
        );
        if (report?.status !== "done")
          return await this.stop(project, card, fang.id, "blocked", report?.summary ?? "stopped");
        await wt.commitAll(`fix(${card.id}): address review findings`);
        if (hasRemote) await wt.push(branch);
      }

      // Approval for high risk (decision 23).
      if (needsApproval(risk, s.quality.approvalRisks)) {
        await this.d.setCardStatus(project, card, "awaiting_approval");
        this.d.notify(
          "card.high_risk_approval",
          `${card.id} needs your approval`,
          `High-risk change ready to merge: ${pr.url}`,
          `/p/${project.slug}/board`,
        );
        await new Promise<void>((resolve) => this.approvals.set(`${project.slug}/${card.id}`, resolve));
      }

      // Swallow: merge, one at a time, only with green (or absent) checks.
      const merged = await this.d.mergeLock(async () => {
        if (hasRemote) {
          // Another card may have merged meanwhile: bring the branch up to date (lessons merge as a union).
          await git.tryRun("fetch", "origin");
          if (!(await wt.rebase(base))) return "conflict" as const;
          await wt.run("push", "--force-with-lease", "origin", branch);
        }
        const state = await this.waitForChecks(project, card, branch);
        if (state === "failure") return "ci_failed" as const;
        await this.d.backend.merge(project, card, pr.number, `${card.type}(${card.id}): ${card.title}`);
        return "merged" as const;
      });
      if (merged !== "merged") {
        const why =
          merged === "conflict"
            ? `The branch conflicts with ${defaultBranch}; it needs a new run of this card.`
            : "CI failed on the pull request.";
        return await this.stop(project, card, fang.id, "blocked", why);
      }

      // Digest: evidence for the catalog, the card report on the issue, general lessons as a catalog proposal.
      this.d.recordMerge(project, card, worktree, rounds === 1 && !this.escalated.has(fang.id));
      this.escalated.delete(fang.id);
      await this.d.backend.comment(
        project,
        card,
        `### BOROS card report\n\n- PR: ${pr.url}\n- Risk: ${risk}\n\n${report.summary}\n\n**Decisions**\n${report.decisions.map((x) => `- ${x}`).join("\n") || "- none"}`,
      );
      const general = report.lessons.filter((l) => l.scope === "general");
      if (general.length > 0) await this.d.proposeToCatalog(project, card, general).catch(() => {});
      this.d.db.run(
        "UPDATE runs SET window_pct_start = ?, window_pct_end = ? WHERE card_id = ? AND project = ? AND window_pct_start IS NULL",
        windowStart,
        this.d.windowPct(),
        card.id,
        project.slug,
      );
      await this.d.setCardStatus(project, card, "done");
      this.d.sessions.end(fang.id);
      this.d.notify("card.finished", `${card.id} merged`, card.title, `/p/${project.slug}`);
      return "merged";
    } finally {
      this.d.db.run("DELETE FROM leases WHERE project = ? AND card_id = ?", project.slug, card.id);
      await git.removeWorktree(worktree).catch(() => {});
    }
  }

  /** Wait for CI to finish (merges hold the lock meanwhile: they are one at a time anyway). */
  private async waitForChecks(project: Project, card: Card, branch: string) {
    const deadline = Date.now() + (this.d.checksTimeoutMs ?? 60 * 60_000);
    for (;;) {
      const state = await this.d.backend.checks(project, card, branch);
      if (state !== "pending") return state;
      if (Date.now() > deadline) return "failure" as const;
      await new Promise((r) => setTimeout(r, 20_000));
    }
  }

  /** One fang turn, handling escalations (needs decision / research) and the token budget until done or blocked. */
  private async converse(
    project: Project,
    card: Card,
    sessionId: string,
    prompt: string,
  ): Promise<FangReport | null> {
    const s = this.d.settings.get();
    let message = prompt;
    let alerted = false;
    let failures = 0;
    for (;;) {
      const turn = await this.d.sessions.send(sessionId, message, "heart");
      if (turn.tokens >= card.tokenBudget * s.cards.budgetAlert && !alerted) {
        alerted = true;
        this.d.notify(
          "card.budget_alert",
          `${card.id} used ${Math.round((turn.tokens / card.tokenBudget) * 100)}% of its budget`,
          card.title,
          `/p/${project.slug}`,
        );
      }
      const report = parseFangReport(turn.text);
      const overBudget = turn.tokens >= card.tokenBudget;
      if (!report && !overBudget) {
        if (turn.isError && ++failures >= s.quality.cardFailureLimit) {
          return {
            status: "blocked",
            summary: `The agent failed ${failures} times: ${turn.text.slice(-500)}`,
            decisions: [],
            lessons: [],
          };
        }
        message = "Finish with the boros-report block as described in your instructions.";
        continue;
      }
      if (report && (report.status === "done" || report.status === "blocked") && !overBudget) return report;

      // Escalation: pause this card and wait for the user (decision 24).
      this.escalated.add(sessionId);
      const question = overBudget
        ? `Token budget exhausted (${turn.tokens} of ${card.tokenBudget}). Reply "continue" to allow another budget, or tell me what to do.`
        : `${report?.question ?? report?.summary}\n${(report?.options ?? []).map((o, i) => `${i + 1}. ${o}`).join("\n")}${report?.recommendation ? `\nRecommended: ${report.recommendation}` : ""}`;
      const event: EventName =
        report?.status === "research_request" ? "card.research_request" : "card.needs_decision";
      await this.d.setCardStatus(project, card, "needs_decision");
      this.d.sessions.setState(sessionId, "waiting_user");
      this.d.notify(
        event,
        `${card.id} needs you`,
        question.slice(0, 200),
        `/p/${project.slug}/fang/${card.id}`,
      );
      const reply = await new Promise<string>((resolve) => this.replyWaiters.set(sessionId, resolve));
      if (/^cancel\b/i.test(reply.trim())) return null;
      await this.d.setCardStatus(project, card, "in_progress");
      if (overBudget) card = { ...card, tokenBudget: card.tokenBudget * 2 };
      message = `The user answered: ${reply}`;
    }
  }

  private async review(
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
  ) {
    const diff = await new Git(worktree).run("diff", `${base}...HEAD`);
    const chew = this.d.sessions.start({
      project: project.slug,
      kind: "chew",
      role: "chew",
      risk,
      title: `Review ${card.id}`,
      cardId: card.id,
      cwd: worktree,
      level: "investigator",
      instructions: this.d.instructions.chew(brief, diff),
      readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.catalogDir],
      skillDirs: [],
      allowWebSearch: false,
    });
    try {
      let turn = await this.d.sessions.send(
        chew.id,
        "Review the change now. Finish with the boros-verdict block.",
        "heart",
      );
      let verdict = parseVerdict(turn.text);
      if (!verdict) {
        turn = await this.d.sessions.send(chew.id, "Finish with the boros-verdict block.", "heart");
        verdict = parseVerdict(turn.text);
      }
      return (
        verdict ?? { verdict: "changes" as const, findings: ["The reviewer did not produce a verdict."] }
      );
    } finally {
      this.d.sessions.end(chew.id);
    }
  }

  private async stop(
    project: Project,
    card: Card,
    sessionId: string,
    status: "blocked",
    why: string,
  ): Promise<Outcome> {
    await this.d.setCardStatus(project, card, status);
    // The handoff lives on the issue, where the next run (or a person) will look.
    await this.d.backend.comment(project, card, `### BOROS stopped this card\n\n${why}`);
    this.d.sessions.end(sessionId);
    this.d.notify("card.blocked", `${card.id} blocked`, why.slice(0, 200), `/p/${project.slug}`);
    return "blocked";
  }
}

function prBody(card: Card, report: FangReport, references: Array<{ github: string; sha: string }>): string {
  const lessons = report.lessons.filter((l) => l.scope === "project");
  return [
    `Closes #${card.issue?.number ?? "?"}`,
    "",
    report.summary,
    "",
    "### Decisions",
    report.decisions.map((x) => `- ${x}`).join("\n") || "- none",
    ...(lessons.length > 0
      ? ["", "### Lessons (added to `.claude/rules/lessons.md`)", ...lessons.map((l) => `- ${l.text}`)]
      : []),
    ...(references.length > 0
      ? ["", "### Ported from", ...references.map((r) => `- ${r.github}@${r.sha.slice(0, 12)}`)]
      : []),
  ].join("\n");
}
