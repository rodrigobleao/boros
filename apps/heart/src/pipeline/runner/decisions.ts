import type { Card, Project } from "@boros/shared";
import { deniedMessage, judgedMessage, splitMessage } from "../../decisions/format";
import type { JudgeQuestion } from "../../judge/judge";
import { headline, notice } from "../../notifications/format";
import type { FangReport } from "../../sessions/protocol";
import type { CardRunner } from "../runner";
import { applyWrite, type PreparedWrite, prepareWrite } from "../write-request";
import { MAX_DIFF, type WriteDecision, type WriteStep } from "./support";

/** Questions the fang asks (the judge, research, the user) and its write requests. */
export class RunnerDecisions {
  /**
   * The judge answers a fang's question, given only the question, the card, the project and the user's swaps: never
   * the fang's transcript. Resolves with the message that resumes the fang, or null when only the user may answer.
   */
  async decide(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<string | null> {
    const context = this.active.get(`${project.slug}/${card.id}`)?.research;
    if (!this.d.judge || !this.d.decisions || !context)
      return this.research(project, card, sessionId, worktree, report);
    const question: JudgeQuestion = {
      id: "q",
      text: report.question ?? report.summary,
      options: (report.options ?? []).filter((o) => o.trim() !== ""),
      recommended: report.recommendation,
      kind: report.kind,
    };
    this.d.tell(
      project.slug,
      sessionId,
      `The judge decides the fang's question instead of asking you: ${question.text.slice(0, 300)}`,
    );
    const [verdict] = await this.d.judge.judge({ project, card, risk: context.risk, questions: [question] });
    if (!verdict || verdict.verdict === "user") {
      this.d.tell(project.slug, sessionId, `Only you can answer this one: ${verdict?.why ?? "no verdict"}`);
      return null;
    }
    if (verdict.verdict === "deny") {
      const next = this.d.denials?.record(project.slug, card.id, true) ?? null;
      this.d.tell(project.slug, sessionId, `The judge denied the fang's request: ${verdict.why}`);
      if (next === "research") {
        this.d.tell(project.slug, sessionId, "Too many denials: this question goes to a research session.");
        return this.research(project, card, sessionId, worktree, report);
      }
      if (next === "split") {
        this.d.tell(
          project.slug,
          sessionId,
          "Too many denials again: the fang proposes a split of the card.",
        );
        return splitMessage(verdict.why);
      }
      return deniedMessage(verdict.why);
    }
    this.d.denials?.record(project.slug, card.id, false);
    if (verdict.verdict === "research") return this.research(project, card, sessionId, worktree, report);
    try {
      const decision = await this.d.decisions.recordJudged(project, card, question, verdict);
      this.d.tell(
        project.slug,
        sessionId,
        `The judge decided provisionally (${decision.id}, confidence ${decision.confidence}): ${decision.choice}`,
      );
      return judgedMessage(decision);
    } catch (e) {
      this.d.tell(
        project.slug,
        sessionId,
        `The judge's decision could not be stored, so it is researched: ${e instanceof Error ? e.message : String(e)}`,
      );
      return this.research(project, card, sessionId, worktree, report);
    }
  }

  /**
   * Have a research session answer a fang's question. Resolves with the message that resumes the fang, or null when
   * nothing could be decided and the user must be asked.
   */
  async research(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<string | null> {
    const context = this.active.get(`${project.slug}/${card.id}`)?.research;
    if (!this.d.decisions || !context) return null;
    this.d.tell(
      project.slug,
      sessionId,
      `Researching the fang's question instead of asking you: ${(report.question ?? report.summary).slice(0, 300)}`,
    );
    try {
      const { decision, message } = await this.d.decisions.research({
        project,
        card,
        risk: context.risk,
        worktree,
        readDirs: context.readDirs,
        brief: context.brief,
        report,
      });
      this.d.tell(
        project.slug,
        sessionId,
        `Decided provisionally (${decision.id}, confidence ${decision.confidence}): ${decision.choice}`,
      );
      return message;
    } catch (e) {
      this.d.tell(
        project.slug,
        sessionId,
        `The research failed, so you are asked instead: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  /** The decisions of a fang's finished report become provisional links of its card; a failure never stops it. */
  async recordDecisions(
    this: CardRunner,
    project: Project,
    card: Card,
    report: FangReport,
    sessionId: string,
  ) {
    if (report.status !== "done" || !this.d.decisions || report.decisions.length === 0) return;
    await this.d.decisions
      .recordReported(project, card, report.decisions)
      .catch((e) =>
        this.d.tell(
          project.slug,
          sessionId,
          `The card's decisions could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }

  /**
   * A fang asked for a write in a protected path. Invalid requests go straight back to it; a prey copy that
   * would overwrite the project's changes becomes a question; the rest waits for the user's approval.
   */
  async handleWrite(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    report: FangReport,
  ): Promise<WriteStep> {
    const resume = (message: string, invalid = false): WriteStep => ({
      next: "resume",
      message: `${message}\nContinue the card and finish with the boros-report block.`,
      invalid,
    });
    const prepared = await prepareWrite({
      ask: report.write,
      project: project.slug,
      card,
      worktree,
      preyDir: this.d.preyDir,
    });
    if (prepared.outcome === "rejected")
      return resume(`Your write_request was rejected: ${prepared.reason}. Nothing was written.`, true);
    if (prepared.outcome === "conflict") {
      const diff =
        prepared.diff.length > MAX_DIFF ? `${prepared.diff.slice(0, MAX_DIFF)}\n[truncated]` : prepared.diff;
      const why = `Copying ${prepared.item} would overwrite files that differ from the previously adopted prey version: ${prepared.paths.join(", ")}.`;
      const details = `${why} Nothing was written.\n\n\`\`\`\`diff\n${diff}\n\`\`\`\``;
      this.d.tell(project.slug, sessionId, details);
      await this.d.backend.comment(project, card, `### boros needs a decision\n\n${details}`);
      return {
        next: "ask",
        question: `${why} The diff is in the card's chat and issue. How should the fang proceed?`,
        context: `Your write_request was not applied. ${why} Nothing was written.`,
      };
    }
    // A copy identical to the prey's current version needs no approval (ADR 0013): the prey is reviewed,
    // the heart read the files itself, and the card's pull request is reviewed and merged as usual.
    if (prepared.request.kind === "prey")
      return this.writeApproved(project, card, sessionId, worktree, prepared, resume, "The heart copied");
    return this.awaitWrite(project, card, sessionId, worktree, prepared, resume);
  }

  async awaitWrite(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prepared: PreparedWrite,
    resume: (message: string) => WriteStep,
  ): Promise<WriteStep> {
    const { request } = prepared;
    const decided = new Promise<WriteDecision>((decide) =>
      this.writes.set(request.id, { request, sessionId, decide }),
    );
    const summary = `Write ${request.files.length} protected file(s), ${request.label}: ${request.files.map((f) => f.path).join(", ")}`;
    await this.d.setCardStatus(project, card, "needs_decision");
    this.d.sessions.setState(sessionId, "waiting_user");
    this.d.tell(project.slug, sessionId, `${summary}\nWaiting for your approval in the approvals panel.`);
    const files = request.files.length;
    const ask = notice(
      headline(card.title, "needs your approval"),
      `It wants to write ${files} protected file${files === 1 ? "" : "s"}.`,
      "Approve or reject it in the approvals panel.",
    );
    this.d.notify("card.needs_decision", ask.title, ask.body, `/p/${project.slug}/fang/${card.id}`);
    const decision = await decided;

    if (decision.kind === "reply" && /^cancel\b/i.test(decision.text.trim())) return { next: "cancel" };
    await this.d.setCardStatus(project, card, "in_progress");
    if (decision.kind !== "approved") {
      this.escalated.add(sessionId);
      return resume(
        decision.kind === "rejected"
          ? "The user rejected your write_request. Nothing was written."
          : `The user did not approve your write_request. Nothing was written. The user answered: ${decision.text}`,
      );
    }
    return this.writeApproved(
      project,
      card,
      sessionId,
      worktree,
      prepared,
      resume,
      "The user approved your write_request. The heart wrote",
    );
  }

  async writeApproved(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    worktree: string,
    prepared: PreparedWrite,
    resume: (message: string) => WriteStep,
    done: string,
  ): Promise<WriteStep> {
    const { request } = prepared;
    try {
      const written = await applyWrite(
        worktree,
        prepared,
        request.item
          ? `chore(${card.id}): copy ${request.item} from the prey`
          : `chore(${card.id}): write protected files approved by the user`,
      );
      this.d.tell(project.slug, sessionId, `Wrote ${request.label}: ${written.join(", ")}`);
      return resume(`${done} and committed these files:\n${written.map((p) => `- ${p}`).join("\n")}`);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.d.tell(project.slug, sessionId, `The write failed: ${why}`);
      return resume(`Writing your write_request failed: ${why}. Nothing was written.`);
    }
  }
}
