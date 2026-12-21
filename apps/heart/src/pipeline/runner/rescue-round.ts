import type { Card, Project } from "@boros/shared";
import type { Db } from "../../db/database";
import { Git } from "../../git";
import { cardBrief } from "../../project/brief";
import { isGlob } from "../../scheduler/scope-refresh";
import type { FangReport } from "../../sessions/protocol";
import { type RescueRoundMetrics, recordRescueRound, sessionTokens } from "../../usage-metrics/metrics";
import type { CheckedOutReferences } from "../ci-heal";
import { readSplit } from "../replan";
import { RESCUE_BRIEF_LIMIT, type ReviewRoundFindings, rescueBrief } from "../rescue-brief";
import { briefSections, forgetRetrievals, historyRetrievals, unresolvedFindings } from "../rescue-history";
import type { CardRunner } from "../runner";
import { scopeMatcher } from "../write-request";
import { CONTINUE, errorText, type Outcome, QuotaParked, withFacts } from "./support";

export type { ReviewRoundFindings };

/**
 * A card's final clean round (ADR 0115), kept in kv `final-round:<project>/<card>`: `due` when triage found that its
 * replan gives one piece (the card cannot be split), `spent` once the round has started. Absent: never needed.
 */
export type FinalRound = "due" | "spent";

const finalKey = (project: string, card: string): string => `final-round:${project}/${card}`;

/** The card's final round state, or null when it never needed one. */
export function finalRoundOf(db: Pick<Db, "kvGet">, project: string, card: string): FinalRound | null {
  const v = db.kvGet(finalKey(project, card));
  return v === "due" || v === "spent" ? v : null;
}

/** Record the card's final round state; null forgets it. */
export function setFinalRound(
  db: Pick<Db, "kvSet" | "run">,
  project: string,
  card: string,
  state: FinalRound | null,
): void {
  if (state === null) db.run("DELETE FROM kv WHERE key = ?", finalKey(project, card));
  else db.kvSet(finalKey(project, card), state);
}

/**
 * Why a card cannot be split (ADR 0115), or null when it can: it writes one file, it is already a piece of a split,
 * or its replan gave one piece (its final round was recorded). Such a card gets one final clean round instead.
 */
export function cannotSplit(
  db: Pick<Db, "kvGet">,
  project: string,
  card: Pick<Card, "id" | "writeScope">,
): string | null {
  const [only, ...more] = card.writeScope;
  if (only !== undefined && more.length === 0 && !isGlob(only)) return `it writes one file, ${only}`;
  const split = readSplit(db, project, card.id);
  if (split) return `it is already a piece of the split of ${split.from}`;
  if (finalRoundOf(db, project, card.id) !== null) return "its replan found no smaller split";
  return null;
}

/**
 * The words of the stop after a final round that still asks for changes: blocked-card triage reads them and leaves the
 * card to the digest, never retried or split (ADR 0115).
 */
export const FINAL_ROUND_STOP = "after its final clean round";

/** Why the review loop stops a card whose final round still asks for changes. */
export function finalRoundStop(why: string, opens: readonly number[]): string {
  return `The review still requests changes ${FINAL_ROUND_STOP} by the strongest AI (open blocking findings after each round: ${opens.join(", ")}), and the card cannot be split (${why}): it goes to the digest with this reason.`;
}

/** What a rescue round leaves: its fix committed (the review follows), or the card stopped. */
export type RescueResult =
  | { kind: "fixed"; ai: string | null; session: string; report: FangReport }
  | { kind: "stopped"; outcome: Outcome };

/**
 * How many changes each round asked, for the digest's one-line summary. `ai` is the rescue AI that made the later
 * fixes, or null when the fang made them all.
 */
export function roundsSummary(rounds: ReviewRoundFindings[], ai: string | null): string {
  const asked = rounds.map(
    (r) => `round ${r.round} asked ${r.findings.length} change${r.findings.length === 1 ? "" : "s"}`,
  );
  const last = rounds.at(-1)?.findings[0] ?? "";
  const by = ai ? `, the later fixes by the rescue AI ${ai}` : "";
  return `Review still requests changes after ${rounds.length} rounds${by}: ${asked.join(", ")}. Still open: ${last}`;
}

/** Every round's findings in full, for the stop comment on the issue. */
export function roundsAppendix(rounds: ReviewRoundFindings[]): string {
  return rounds
    .map(
      (r, i) =>
        `**Review round ${r.round}${i === rounds.length - 1 ? " (the last)" : ""}:**\n${r.findings.map((f, n) => `${n + 1}. ${f}`).join("\n")}`,
    )
    .join("\n\n");
}

/**
 * A rescue round (HEART-112, ADR 0107): one clean executor session in the rescue role fixes the card on its branch, for
 * a review round after `quality.maxReviewRounds` (or any round of a card that reached that level before). It resumes
 * no earlier session and is given no transcript (#1281): its brief holds the card, where the branch stands, every
 * unresolved finding, the recorded decisions and the attempts so far, and its history tool reads the rest of the
 * card's own history. The card's rescue level is recorded before the session starts, so a retry or a restart starts
 * at it again; there is no limit of one rescue per card. It may ask to widen the write scope like any fang; files it
 * changes outside the scope stop the card for `out_of_scope`. What the round came to (outcome, duration, brief size,
 * tokens, history reads) is recorded when it ends.
 */
export async function rescueRound(
  runner: CardRunner,
  r: {
    project: Project;
    card: Card;
    risk: Card["risk"];
    worktree: string;
    base: string;
    branch: string;
    hasRemote: boolean;
    push: boolean;
    fang: string;
    references: CheckedOutReferences;
    rounds: ReviewRoundFindings[];
    /** Why a retried card was blocked: the brief reads it back from the retry's record, like the history tool. */
    earlier: string | null;
    pr?: number;
    /** The review round the fix is for (the review that follows it); 3 by default, the first rescue round. */
    round?: number;
    /** The card's final clean round (ADR 0115): it cannot be split, and this is its last fix. */
    final?: boolean;
  },
): Promise<RescueResult> {
  const { project, card, risk, worktree, base } = r;
  const stopped = (outcome: Outcome): RescueResult => ({ kind: "stopped", outcome });
  const scope = { project: project.slug, card: card.id };
  // Read before the level is recorded: a round that cannot say which commit it starts from does not start.
  let head: string;
  try {
    head = await new Git(worktree).head();
  } catch (e) {
    throw new Error(
      `The rescue round of ${card.id} did not start and is not spent: the head commit of ${r.branch} could not be read (${errorText(e)})`,
      { cause: e },
    );
  }
  runner.d.recovery?.spendRescue(project.slug, card.id);
  const startedAt = runner.clock().getTime();
  const current = runner.current(project, card);
  const brief = rescueBrief({
    card: cardBrief(project, { ...current, risk }, { references: r.references, preyDir: runner.d.preyDir }),
    where: CONTINUE(r.branch),
    branch: r.branch,
    pr: r.pr ?? null,
    head,
    rounds: r.rounds,
    unresolved: unresolvedFindings(runner.d.db, scope),
    sections: briefSections(runner.d.db, scope),
    limit: RESCUE_BRIEF_LIMIT,
  });
  forgetRetrievals(scope);
  /** Record what the round came to: once, on whichever path it ends. */
  const measure = (outcome: RescueRoundMetrics["outcome"], session: string | null): void => {
    const now = runner.clock();
    recordRescueRound(runner.d.db, project.slug, card.id, {
      at: now.toISOString(),
      session,
      outcome,
      durationMs: now.getTime() - startedAt,
      briefChars: brief.length,
      tokens: session ? sessionTokens(runner.d.db, session) : null,
      historyRetrievals: session ? historyRetrievals(scope) : null,
    });
    forgetRetrievals(scope);
  };
  let id: string;
  try {
    id = runner.d.sessions.start({
      project: project.slug,
      kind: "fang",
      role: "rescue",
      risk,
      title: `${card.id} ${r.final ? "final round" : "rescue round"}`,
      cardId: card.id,
      cwd: worktree,
      level: "executor",
      instructions: runner.d.instructions.fang(
        withFacts(brief, await runner.relatedFacts(project, card, worktree)),
      ),
      readDirs: [
        ...project.repos.filter((x) => x.name !== card.repo).map((x) => x.path),
        ...r.references.map((x) => x.dir),
        runner.d.preyDir,
      ],
      skillDirs: [],
      allowWebSearch: false,
    }).id;
  } catch (e) {
    measure("not_started", null);
    const why = `The review still requests changes and the rescue round could not start: ${errorText(e)}`;
    return stopped(
      await runner.stop(
        project,
        card,
        r.fang,
        worktree,
        why,
        "review_exhausted",
        [],
        "",
        "the rescue round could not start",
      ),
    );
  }
  const ai = runner.d.sessions.route(id)?.ai ?? null;
  runner.d.tell(
    project.slug,
    r.fang,
    r.final
      ? `A stronger AI${ai ? ` (${ai})` : ""} fixes round ${r.round ?? 3}: the final clean round, since the card cannot be split.`
      : `A stronger AI${ai ? ` (${ai})` : ""} fixes round ${r.round ?? 3}: a rescue round.`,
  );
  // The rescue session is the card's fang while it works: cancelling, scope answers and replies reach it.
  const entry = runner.active.get(`${project.slug}/${card.id}`);
  if (entry) entry.fang = id;
  const restore = () => {
    if (entry) entry.fang = r.fang;
  };
  // A stop or a cancel ends the session it is given: the card's own fang ends with the rescue session.
  const endFang = (how: RescueRoundMetrics["outcome"], outcome: Outcome): RescueResult => {
    measure(how, id);
    runner.d.sessions.end(r.fang);
    return stopped(outcome);
  };
  try {
    runner.d.sessions.setPhase(id, "fix");
    const report = await runner.converse(
      project,
      card,
      id,
      worktree,
      r.final
        ? "Take this final round now: address every open finding above; it is the card's last fix. Finish with the boros-report block."
        : "Take this rescue round now: address every finding of the reviews. Finish with the boros-report block.",
    );
    if (!report || runner.cancelledWhy(project, card)) {
      restore();
      return endFang("cancelled", await runner.cancelled(project, card, id, worktree));
    }
    await runner.followUp(project, card, report.findings, id, worktree, base);
    if (report.status !== "done") {
      restore();
      return endFang(
        "stopped",
        await runner.stop(project, card, id, worktree, report.summary, runner.blockCause(report)),
      );
    }
    // The scope may have been widened while it worked: judge its files against the card as it is now.
    const wt = new Git(worktree);
    await wt.commitAll(`fix(${card.id}): rescue round`);
    const inScope = scopeMatcher(runner.current(project, card));
    const outside = (await wt.changedFiles(base)).filter((f) => !inScope(f));
    if (outside.length > 0) {
      restore();
      return endFang(
        "stopped",
        await runner.stop(
          project,
          card,
          id,
          worktree,
          `The rescue round changed files outside the write scope: ${outside.join(", ")}`,
          "out_of_scope",
          outside,
        ),
      );
    }
    await runner.recordDecisions(project, card, report, id);
    runner.keepLessons(project, card, report);
    if (r.hasRemote && r.push) await wt.push(r.branch, { rewritten: true });
    restore();
    measure("fixed", id);
    runner.d.sessions.end(id);
    return { kind: "fixed", ai, session: id, report };
  } catch (e) {
    restore();
    // Parked for a quota reset more than a day away (boros#1298): the round was cut short before it could work, so the
    // level it recorded is given back. Its work is kept on the branch.
    const parked = e instanceof QuotaParked;
    if (parked) runner.d.recovery?.refundRescue(project.slug, card.id);
    try {
      measure(parked ? "stopped" : "failed", id);
    } catch (unrecorded) {
      runner.d.tell(
        project.slug,
        r.fang,
        `The failed rescue round of ${card.id} could not be recorded: ${errorText(unrecorded)}`,
      );
    }
    runner.d.sessions.end(id);
    throw e;
  }
}
