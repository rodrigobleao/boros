import type { Card, Project } from "@boros/shared";
import { Git } from "../../git";
import { cardBrief } from "../../project/brief";
import type { FangReport } from "../../sessions/protocol";
import type { CheckedOutReferences } from "../ci-heal";
import type { CardRunner } from "../runner";
import { scopeMatcher } from "../write-request";
import { CONTINUE, errorText, type Outcome, withFacts } from "./support";

/** One review round's findings that sent the card back, each with its evidence. */
export interface ReviewRoundFindings {
  round: number;
  findings: string[];
}

/** What a rescue round leaves: its fix committed (the review follows), or the card stopped. */
export type RescueResult =
  | { kind: "fixed"; ai: string | null; report: FangReport }
  | { kind: "stopped"; outcome: Outcome };

/**
 * The rescue round's brief (HEART-112): what every review asked, with its evidence, and why it comes to a stronger AI.
 * `earlier` is why the card was blocked before, for a card retried because its review was exhausted.
 */
export function rescueBrief(rounds: ReviewRoundFindings[], branch: string, earlier: string | null): string {
  const lines = [
    "### Third review round (rescue)",
    CONTINUE(branch),
    "",
    "The review kept requesting changes and the card's fang could not satisfy it. You are a stronger AI taking one third round: read every review's findings and their evidence, fix the root cause, and keep the rest of the work. The review runs again on your change; there is no fourth round.",
  ];
  if (earlier) lines.push("", "**Why the card was blocked before:**", earlier.trim());
  for (const r of rounds) {
    lines.push("", `**Review round ${r.round} requested:**`, ...r.findings.map((f, i) => `${i + 1}. ${f}`));
  }
  return lines.join("\n");
}

/** How many changes each round asked, for the digest's one-line summary. */
export function roundsSummary(rounds: ReviewRoundFindings[], ai: string | null): string {
  const asked = rounds.map(
    (r) => `round ${r.round} asked ${r.findings.length} change${r.findings.length === 1 ? "" : "s"}`,
  );
  const last = rounds.at(-1)?.findings[0] ?? "";
  return `Review still requests changes after ${rounds.length} rounds, the last by the rescue AI${ai ? ` ${ai}` : ""}: ${asked.join(", ")}. Still open: ${last}`;
}

/** Every round's findings in full, for the stop comment on the issue. */
export function roundsAppendix(rounds: ReviewRoundFindings[]): string {
  return rounds
    .map(
      (r, i) =>
        `**Review round ${r.round}${i === rounds.length - 1 ? " (after the rescue round)" : ""}:**\n${r.findings.map((f, n) => `${n + 1}. ${f}`).join("\n")}`,
    )
    .join("\n\n");
}

/**
 * The rescue round (HEART-112): one fresh executor session in the rescue role, briefed with every review's findings,
 * fixes the card on its branch. Its round is spent before it starts, so a restart never runs a second one. It may ask
 * to widen the write scope like any fang; files it changes outside the scope stop the card for `out_of_scope`.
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
    earlier: string | null;
  },
): Promise<RescueResult> {
  const { project, card, risk, worktree, base } = r;
  const stopped = (outcome: Outcome): RescueResult => ({ kind: "stopped", outcome });
  runner.d.recovery?.spendRescue(project.slug, card.id);
  const current = runner.current(project, card);
  const brief = cardBrief(
    project,
    { ...current, risk },
    { references: r.references, preyDir: runner.d.preyDir },
  );
  let id: string;
  try {
    id = runner.d.sessions.start({
      project: project.slug,
      kind: "fang",
      role: "rescue",
      risk,
      title: `${card.id} rescue round`,
      cardId: card.id,
      cwd: worktree,
      level: "executor",
      instructions: runner.d.instructions.fang(
        withFacts(
          `${brief}\n\n${rescueBrief(r.rounds, r.branch, r.earlier)}`,
          await runner.relatedFacts(project, card, worktree),
        ),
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
    `A stronger AI${ai ? ` (${ai})` : ""} takes a third round: the rescue round.`,
  );
  // The rescue session is the card's fang while it works: cancelling, scope answers and replies reach it.
  const entry = runner.active.get(`${project.slug}/${card.id}`);
  if (entry) entry.fang = id;
  const restore = () => {
    if (entry) entry.fang = r.fang;
  };
  // A stop or a cancel ends the session it is given: the card's own fang ends with the rescue session.
  const endFang = (outcome: Outcome): RescueResult => {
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
      "Take the third round now: address every finding of the reviews. Finish with the boros-report block.",
    );
    if (!report || runner.cancelledWhy(project, card)) {
      restore();
      return endFang(await runner.cancelled(project, card, id, worktree));
    }
    await runner.followUp(project, card, report.findings, id, worktree, base);
    if (report.status !== "done") {
      restore();
      return endFang(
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
    runner.d.sessions.end(id);
    return { kind: "fixed", ai, report };
  } catch (e) {
    restore();
    runner.d.sessions.end(id);
    throw e;
  }
}
