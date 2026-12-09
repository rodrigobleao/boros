import type { Card, Project } from "@boros/shared";
import { Git } from "../../git";
import type { StartSession } from "../../sessions/manager";
import {
  parseVerdict,
  parseVerification,
  type ReviewFinding,
  type Verification,
} from "../../sessions/protocol";
import { confirmed, findingWithEvidence, followUpsOf, reviewComment, triage, verifierList } from "../review";
import type { CardRunner } from "../runner";
import { sameFamilyComment } from "./failover";
import { CRASH_REASON, chewRestartMessage, freshSessionNote } from "./resume";
import { type ChewReview, errorText, restartHead } from "./support";

/** The reviewer (chew), the review round of a card run and the verifier of its findings (ADR 0048). */
export class RunnerReviewing {
  /** Run the reviewer; its verdict, or its text when the verdict block cannot be read. */
  async chew(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
    /** The fang whose work is reviewed: the review goes to another family than its AI's when one is eligible. */
    fangSession?: string,
  ): Promise<ChewReview> {
    // Fetched first: the reviewer cannot fetch, and judges the branch against what the default branch is now.
    const facts = await this.relatedFacts(project, card, worktree);
    const diff = await new Git(worktree).run("diff", `${base}...HEAD`);
    const spec: StartSession = {
      project: project.slug,
      kind: "chew",
      role: "chew",
      risk,
      title: `Review ${card.id}`,
      cardId: card.id,
      cwd: worktree,
      level: "investigator",
      instructions: this.d.instructions.chew(facts ? `${brief}\n\n${facts}` : brief, diff),
      readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.preyDir],
      skillDirs: [],
      allowWebSearch: false,
      avoidFamily: fangSession ? (this.d.sessions.route(fangSession)?.family ?? null) : null,
    };
    // A review the heart's restart cut short resumes, with what the reviewer had already read and found.
    const previous = this.resumable.interrupted("chew", project.slug, card.id, worktree);
    const chew = this.d.sessions.start(
      previous ? { ...spec, id: previous.session, resume: previous.runtimeSessionId } : spec,
    );
    this.resumable.remember("chew", project.slug, card.id, chew.id, worktree);
    try {
      const ask = "Review the change now. Finish with the boros-verdict block.";
      const reason = this.restarts.get(`${project.slug}/${card.id}`) ?? CRASH_REASON;
      let turn = await this.sendHeld(
        project,
        card,
        chew.id,
        previous ? chewRestartMessage(reason, await restartHead(worktree, null, base)) : ask,
      );
      if (turn.resumeRefused) {
        await this.d.backend
          .comment(project, card, freshSessionNote("chew", reason))
          .catch((e: unknown) =>
            this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
          );
        this.d.sessions.end(chew.id);
        this.d.sessions.start({ ...spec, id: chew.id });
        turn = await this.sendHeld(project, card, chew.id, ask);
      }
      // A reviewer that could not review at all hands the review to the next eligible AI (ADR 0031).
      while (turn.isError && turn.unavailable) {
        if (!(await this.failOver(project, card, chew.id, turn.unavailable))) break;
        turn = await this.d.sessions.send(chew.id, ask, "heart");
      }
      const reviewer = this.d.sessions.route(chew.id);
      if (reviewer?.sameFamily) {
        await this.d.backend
          .comment(project, card, sameFamilyComment(reviewer))
          .catch((e: unknown) =>
            this.d.notify("heart.problem", `Could not comment on ${card.id}`, errorText(e)),
          );
      }
      const review = turn.text;
      let verdict = parseVerdict(review);
      if (!verdict) {
        turn = await this.sendHeld(project, card, chew.id, "Finish with the boros-verdict block.");
        verdict = parseVerdict(turn.text);
      }
      if (verdict) return { kind: "verdict", verdict, diff };
      // Never lose the review: its findings may be in the text even when the verdict block cannot be read.
      const text = review.trim().slice(0, 8_000);
      return {
        kind: "unread",
        text: text
          ? `The reviewer's verdict could not be read. Its review follows; address what it asks:\n${text}`
          : "The reviewer did not produce a verdict.",
      };
    } finally {
      this.d.sessions.end(chew.id);
      this.resumable.forget("chew", project.slug, card.id);
    }
  }

  /**
   * One review round of a card run (ADR 0048). Resolves with the findings that send the card back to its fang:
   * blocking ones that cite evidence or a rule and that the verifier confirmed. Nits and set-aside findings are posted
   * as one comment on the pull request; pre-existing problems become follow-up cards. An unreadable verdict still
   * goes to the fang as text, so no change merges unreviewed.
   */
  async reviewRound(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    base: string,
    brief: string,
    pr: number,
    fangId: string,
  ): Promise<string[]> {
    const review = await this.chew(project, card, risk, worktree, base, brief, fangId);
    if (review.kind === "unread") return [review.text];
    const sorted = triage(review.verdict.verdict, review.verdict.findings);
    const verified =
      sorted.blocking.length > 0
        ? confirmed(
            sorted.blocking,
            await this.verify(project, card, risk, worktree, brief, review.diff, sorted.blocking),
          )
        : { confirmed: [], rejected: [] };
    const followUps = followUpsOf(sorted.preExisting);
    if (followUps.filed.length > 0)
      await this.followUp(project, card, followUps.filed, fangId, worktree, base);
    const comment = reviewComment({
      nits: sorted.nits,
      unsupported: sorted.unsupported,
      rejected: verified.rejected,
      unfiled: followUps.unfiled,
    });
    if (comment)
      await this.d.backend
        .commentPullRequest(project, card, pr, comment)
        .catch((e: unknown) =>
          this.d.notify("heart.problem", `Could not comment on ${card.id}'s pull request`, errorText(e)),
        );
    const set = sorted.unsupported.length + verified.rejected.length;
    if (set > 0)
      this.d.tell(
        project.slug,
        fangId,
        `Set aside ${set} review finding(s): ${sorted.unsupported.length} without evidence or a rule, ${verified.rejected.length} the verifier did not confirm. They are on the pull request.`,
      );
    return verified.confirmed.map(findingWithEvidence);
  }

  /**
   * The verifier (brain/protocols/verify.md): a fresh session that checks each blocking finding against the code.
   * Null when it fails or its answer cannot be read: the caller then sends every finding on.
   */
  async verify(
    this: CardRunner,
    project: Project,
    card: Card,
    risk: Card["risk"],
    worktree: string,
    brief: string,
    diff: string,
    findings: ReviewFinding[],
  ): Promise<Verification | null> {
    let id: string | null = null;
    try {
      const session = this.d.sessions.start({
        project: project.slug,
        kind: "chew",
        role: "chew",
        risk,
        title: `Verify the review of ${card.id}`,
        cardId: card.id,
        cwd: worktree,
        level: "investigator",
        instructions: this.d.instructions.verify(brief, diff, verifierList(findings)),
        readDirs: [...project.repos.filter((r) => r.name !== card.repo).map((r) => r.path), this.d.preyDir],
        skillDirs: [],
        allowWebSearch: false,
      });
      id = session.id;
      const turn = await this.d.sessions.send(
        session.id,
        "Verify the findings now. Finish with the boros-verification block.",
        "heart",
      );
      return turn.isError ? null : parseVerification(turn.text);
    } catch (e) {
      this.d.notify("heart.problem", `The review verifier of ${card.id} failed`, errorText(e));
      return null;
    } finally {
      if (id) this.d.sessions.end(id);
    }
  }
}
