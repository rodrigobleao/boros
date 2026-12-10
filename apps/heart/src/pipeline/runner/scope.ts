import { randomUUID } from "node:crypto";
import type { Card, Project } from "@boros/shared";
import { z } from "zod";
import { deniedMessage } from "../../decisions/format";
import { Git } from "../../git";
import { SCOPE_DENIALS } from "../../judge/denials";
import type { JudgeQuestion } from "../../judge/judge";
import { LESSONS_FILE } from "../../project/lessons";
import type { Scope } from "../../scheduler/scope";
import type { FangReport } from "../../sessions/protocol";
import type { CardRunner } from "../runner";
import {
  classifyWidening,
  isFree,
  protectedPatterns,
  type RunningScope,
  type WideningPath,
  wideningReason,
} from "../scope-widening";
import { scopeMatcher } from "../write-request";
import { chosenOption, LeaseScopes, originalScopeKey, type WriteDecision } from "./support";

/** Widening a card's write scope while its fang runs. */
export class RunnerScope {
  /** The other cards running in the project, with their write scopes as leased now (widenings included). */
  runningScopes(this: CardRunner, project: Project, card: Card): RunningScope[] {
    return this.d.db
      .all<{ card_id: string; scopes: string }>(
        "SELECT card_id, scopes FROM leases WHERE project = ? AND card_id != ?",
        project.slug,
        card.id,
      )
      .map((row) => {
        let scopes: Scope[];
        try {
          const parsed = LeaseScopes.safeParse(JSON.parse(row.scopes));
          // An unreadable lease is taken to cover its whole repository: a false overlap only asks the judge.
          scopes = parsed.success ? parsed.data : [{ repo: card.repo, glob: "**" }];
        } catch {
          // Not JSON: covered the same way as an unreadable lease.
          scopes = [{ repo: card.repo, glob: "**" }];
        }
        return { card: row.card_id, scopes };
      });
  }

  /** Widen the card's write scope, remembering the scope it had before its first widening. */
  async grantScope(
    this: CardRunner,
    project: Project,
    card: Card,
    paths: string[],
    comment: string[],
  ): Promise<Card> {
    if (!this.d.widenScope) return card;
    const key = originalScopeKey(project.slug, card.id);
    if (this.d.db.kvGet(key) === null) this.d.db.kvSet(key, JSON.stringify(card.writeScope));
    const widened = await this.d.widenScope(project, card, paths, comment.join("\n"));
    this.amend(project.slug, widened);
    return this.current(project, widened);
  }

  /**
   * A fang asked to widen its write scope. Paths inside the repository that match no protected pattern and no
   * running card's scope are granted at once, with the fang's justification on the card's issue; anything else is
   * decided by the judge, or by the user's tap once the judge denied the card's widenings SCOPE_DENIALS times.
   * Resolves with the card and the message that resumes the fang, null if the card was cancelled, or undefined when
   * the request names no path at all, or `onlyFree` is set and the heart may not grant it by itself.
   */
  async widen(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    report: FangReport,
    onlyFree = false,
  ): Promise<{ card: Card; message: string } | null | undefined> {
    if (!this.d.widenScope) return undefined;
    const paths = classifyWidening(report.scope, {
      repo: card.repo,
      protectedPatterns: protectedPatterns(this.d.settings.get(), project.slug),
      running: this.runningScopes(project, card),
    });
    if (paths.length === 0) return undefined;
    const why = (report.question ?? report.summary).trim();
    const list = paths.map((p) => p.path).join(", ");
    if (paths.every(isFree)) {
      const widened = await this.grantScope(
        project,
        card,
        paths.map((p) => p.path),
        [
          "### Write scope widened (inside the repository, granted by the heart)",
          "",
          `Added: ${list}`,
          "",
          `**The fang's justification:** ${why}`,
        ],
      );
      this.d.tell(
        project.slug,
        sessionId,
        `Widened ${card.id}'s write scope with ${list}: inside the repository, no protected path, no running card's scope.`,
      );
      return {
        card: widened,
        message: `Your write scope now also includes: ${list}. Continue the card and finish with the boros-report block.`,
      };
    }
    if (onlyFree) return undefined;
    const denied = this.d.denials?.scopeDenials(project.slug, card.id) ?? 0;
    if (this.d.judge && denied < SCOPE_DENIALS) return this.judgeScope(project, card, sessionId, paths, why);
    if (this.d.judge)
      this.d.tell(
        project.slug,
        sessionId,
        `The judge denied ${denied} widenings of ${card.id}'s write scope: this one waits for your tap.`,
      );
    return this.askUserScope(project, card, sessionId, paths, why);
  }

  /** The user's tap decides a widening; paths that can never be in a write scope are refused first. */
  async askUserScope(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    paths: WideningPath[],
    why: string,
  ): Promise<{ card: Card; message: string } | null> {
    const grantable = paths.filter((p) => p.outside === null).map((p) => p.path);
    const never = paths.filter((p) => p.outside !== null).map(wideningReason);
    const refused =
      never.length > 0 ? `These paths can never be in your write scope: ${never.join("; ")}. ` : "";
    if (grantable.length === 0)
      return {
        card,
        message: `${refused}Finish the card within your write scope, or report blocked if you cannot. Continue the card and finish with the boros-report block.`,
      };
    const next = await this.askScope(project, card, sessionId, grantable, why);
    return next && refused ? { ...next, message: `${refused}${next.message}` } : next;
  }

  /**
   * The judge decides a widening the heart may not grant by itself: grant it, hand the change to the running card
   * whose scope it overlaps, leave it to a follow-up card, or deny it.
   */
  async judgeScope(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    paths: WideningPath[],
    why: string,
  ): Promise<{ card: Card; message: string } | null> {
    const judge = this.d.judge;
    const risk = this.active.get(`${project.slug}/${card.id}`)?.research?.risk ?? card.risk;
    const grantable = paths.filter((p) => p.outside === null).map((p) => p.path);
    const asked = paths.map((p) => p.path);
    const overlapping = [...new Set(paths.flatMap((p) => p.overlaps))];
    const grant =
      grantable.length > 0 ? `Grant: add ${grantable.join(", ")} to ${card.id}'s write scope` : null;
    const handTo = overlapping.map((id) => ({
      id,
      option: `Hand the change to ${id}: ${card.id} finishes without it`,
    }));
    const followUp = `Leave it to a follow-up card: ${card.id} finishes without it and reports it as a finding`;
    const options = [...(grant ? [grant] : []), ...handTo.map((h) => h.option), followUp];
    const question: JudgeQuestion = {
      id: "q",
      text: [
        `The fang of ${card.id} asks to widen its write scope with: ${asked.join(", ")}.`,
        `Its justification: ${why}`,
        "",
        "The heart did not grant it by itself:",
        ...paths.map((p) => `- ${wideningReason(p)}`),
        "",
        "Grant it, hand the change to the running card whose write scope it overlaps, leave it to a follow-up card, or deny it. A path outside the repository is never granted.",
      ].join("\n"),
      options,
      kind: "write-scope",
    };
    this.d.tell(
      project.slug,
      sessionId,
      `The judge decides ${card.id}'s request to widen its write scope with ${asked.join(", ")}.`,
    );
    const [verdict] = judge ? await judge.judge({ project, card, risk, questions: [question] }) : [];
    if (!verdict || verdict.verdict === "user" || verdict.verdict === "research") {
      this.d.tell(
        project.slug,
        sessionId,
        `The judge left this widening to you: ${verdict?.why || "no verdict"}`,
      );
      return this.askUserScope(project, card, sessionId, paths, why);
    }
    const finish = "Continue the card and finish with the boros-report block.";
    if (verdict.verdict === "deny") {
      const n = this.d.denials?.recordScopeDenial(project.slug, card.id) ?? 0;
      this.d.tell(project.slug, sessionId, `The judge denied the widening: ${verdict.why}`);
      const next =
        n >= SCOPE_DENIALS ? " Another widening you ask for on this card waits for the user's tap." : "";
      return { card, message: `${deniedMessage(verdict.why)}${next}` };
    }
    if (this.d.decisions)
      await this.d.decisions
        .recordJudged(project, card, question, verdict)
        .catch((e) =>
          this.d.tell(
            project.slug,
            sessionId,
            `The judge's decision on the widening could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
    const chosen = chosenOption(verdict.choice, options);
    if (grant && chosen === grant) {
      const widened = await this.grantScope(project, card, grantable, [
        "### Write scope widened (decided by the judge)",
        "",
        `Added: ${grantable.join(", ")}`,
        "",
        `**The fang's justification:** ${why}`,
        "",
        `**The judge:** ${verdict.rationale}`,
      ]);
      this.d.tell(
        project.slug,
        sessionId,
        `The judge widened ${card.id}'s write scope with ${grantable.join(", ")}.`,
      );
      const never = paths.filter((p) => p.outside !== null).map(wideningReason);
      return {
        card: widened,
        message: `boros's judge granted it: your write scope now also includes: ${grantable.join(", ")}.${never.length > 0 ? ` Never granted: ${never.join("; ")}.` : ""} ${finish}`,
      };
    }
    const hand = handTo.find((h) => h.option === chosen);
    const other = hand
      ? (this.active.get(`${project.slug}/${hand.id}`)?.card ??
        (
          await this.d.backend.listCards(project).catch((e): Card[] => {
            this.d.tell(
              project.slug,
              sessionId,
              `${hand.id} could not be read, so the change goes to a follow-up card: ${e instanceof Error ? e.message : String(e)}`,
            );
            return [];
          })
        ).find((c) => c.id === hand.id))
      : undefined;
    if (hand && other) {
      await this.d.backend
        .comment(
          project,
          other,
          [
            `### A change handed over from ${card.id}`,
            "",
            `${card.id}'s fang needed to change ${asked.join(", ")}, inside this card's write scope. The judge handed the change to this card.`,
            "",
            `**${card.id}'s justification:** ${why}`,
            "",
            `**The judge:** ${verdict.rationale}`,
          ].join("\n"),
        )
        .catch((e) =>
          this.d.tell(
            project.slug,
            sessionId,
            `The handover could not be posted on ${hand.id}: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      this.d.tell(project.slug, sessionId, `The judge handed the change to ${hand.id}.`);
      return {
        card,
        message: `boros's judge handed this change to ${hand.id}, a running card whose write scope covers it: do not change ${asked.join(", ")}. Finish the card within your write scope without it. Why: ${verdict.rationale} ${finish}`,
      };
    }
    this.d.tell(project.slug, sessionId, "The judge left the change to a follow-up card.");
    return {
      card,
      message: `boros's judge left this change to a follow-up card: do not change ${asked.join(", ")}. Finish the card within your write scope and list the change in your report's findings, one entry per file, so it becomes a card of its own. Why: ${verdict.rationale} ${finish}`,
    };
  }

  /**
   * The files a widened card changed outside the write scope it started with, for the reviewer, who must comment on
   * each. Empty when the card was never widened or changed nothing outside it.
   */
  async widenedFiles(
    this: CardRunner,
    project: Project,
    card: Card,
    worktree: string,
    base: string,
  ): Promise<string> {
    const raw = this.d.db.kvGet(originalScopeKey(project.slug, card.id));
    if (raw === null) return "";
    let original: string[];
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(raw));
      if (!parsed.success) return "";
      original = parsed.data;
    } catch {
      // Not JSON: the heart wrote it, so this never happens; the review simply goes without the list.
      return "";
    }
    const inOriginal = scopeMatcher({ repo: card.repo, writeScope: original });
    const files = (await new Git(worktree).changedFiles(base)).filter(
      (f) => !inOriginal(f) && f !== LESSONS_FILE,
    );
    if (files.length === 0) return "";
    return [
      "## Files outside the card's original write scope",
      `The write scope was widened while the card ran (original scope: ${original.join(", ") || "none"}). Your review must comment on each of these files: why the card had to change it, and whether the change belongs in this card.`,
      ...files.map((f) => `- ${f}`),
    ].join("\n");
  }

  /**
   * Ask the user, with a tap in the chat, to add paths to the card's write scope. Approved, the card's scope (and
   * issue) grows; refused or answered in the chat, it stays as it was and the fang is told why. Null if cancelled.
   */
  async askScope(
    this: CardRunner,
    project: Project,
    card: Card,
    sessionId: string,
    paths: string[],
    question: string,
  ): Promise<{ card: Card; message: string } | null> {
    const id = randomUUID();
    const decided = new Promise<WriteDecision>((decide) =>
      this.scopes.set(id, { id, project: project.slug, card: card.id, paths, question, sessionId, decide }),
    );
    await this.d.setCardStatus(project, card, "needs_decision");
    this.d.sessions.setState(sessionId, "waiting_user");
    this.d.tell(
      project.slug,
      sessionId,
      `Asks to widen ${card.id}'s write scope with: ${paths.join(", ")}. Confirm or reject it in the boros chat.`,
    );
    this.d.notify(
      "card.needs_decision",
      `${card.id} asks for a wider write scope`,
      `${question}\nAdd to the write scope: ${paths.join(", ")}\nConfirm or reject.`,
      `/p/${project.slug}`,
    );
    const decision = await decided;
    if (
      (decision.kind === "reply" && /^cancel\b/i.test(decision.text.trim())) ||
      this.cancelledWhy(project, card)
    )
      return null;
    await this.d.setCardStatus(project, card, "in_progress");
    const finish = "Continue the card and finish with the boros-report block.";
    if (decision.kind === "approved" && this.d.widenScope) {
      const widened = await this.grantScope(project, card, paths, [
        "### Write scope widened (approved by the user)",
        "",
        `Added: ${paths.join(", ")}`,
        "",
        `**The fang's justification:** ${question}`,
      ]);
      return {
        card: widened,
        message: `The user approved: your write scope now also includes: ${paths.join(", ")}. ${finish}`,
      };
    }
    this.escalated.add(sessionId);
    const answered = decision.kind === "reply" ? ` The user answered: ${decision.text}.` : "";
    return {
      card,
      message:
        decision.kind === "reply"
          ? `Your write scope was not widened: only the user's tap in the boros chat widens it.${answered} Finish within your scope, or ask again with "scope" if you still need it. ${finish}`
          : `The user did not widen your write scope. Finish the card within it, or report blocked if you cannot. ${finish}`,
    };
  }
}
