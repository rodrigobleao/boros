import { type BriefSection, HISTORY_TOOL, historyCall } from "./rescue-history";

/** One review round's findings that sent the card back, each with its evidence. */
export interface ReviewRoundFindings {
  round: number;
  findings: string[];
}

export interface RescueBriefInput {
  /** The card's own brief: its write scope and acceptance criteria. Always kept whole. */
  card: string;
  /** The text that tells the session its worktree is on the card's existing branch. */
  where: string;
  branch: string;
  /** The card's pull request, when it has one. */
  pr: number | null;
  /** The branch's head commit the rescue starts from. */
  head: string;
  /** What each review of this run requested. The rescue fixes the last one: its heading names the next round. */
  rounds: ReviewRoundFindings[];
  /** The findings no review has seen fixed, from the pull request's ledger: an earlier run's stay here. */
  unresolved: string[];
  /** The card's history, section by section (decisions, attempts, why it was blocked, CI evidence). */
  sections: BriefSection[];
  /** The brief's size limit in characters; only the history sections are cut to fit. */
  limit?: number;
}

/** The default size limit of a rescue brief, in characters. */
export const RESCUE_BRIEF_LIMIT = 24_000;

/** A section is cut part-way only when at least this much of it stays; less, and all of it is left to the tool. */
const MIN_KEPT = 200;

const heading = (s: BriefSection) => `\n\n**${s.title}:**\n`;

/** What stands where a section's text was cut: how much is omitted, and the tool call that returns it. */
function omitted(s: BriefSection, from: number): string {
  return `[… truncated: ${s.body.length - from} characters of "${s.title}" omitted to fit the brief. Read them with ${historyCall(s.key, from)}]`;
}

/** The numbers of the tracked findings (`[F3]`) a text names. */
const numbersIn = (text: string): Set<string> => new Set(text.match(/\[F\d+\]/g) ?? []);

/**
 * The rescue round's whole first-turn brief (#1281). The session starts clean, so everything it needs is here: the
 * card with its write scope and criteria, where the branch stands, every unresolved finding with its evidence, the
 * recorded decisions with their rationale, the attempts so far and the CI evidence. No transcript is ever part of it:
 * the session reads more with the history tool. Past its limit only the history sections are cut, each cut replaced
 * by the tool call that returns what it left out; the critical facts and the findings are never dropped.
 */
export function rescueBrief(input: RescueBriefInput): string {
  const limit = input.limit ?? RESCUE_BRIEF_LIMIT;
  const lines = [
    input.card,
    "",
    `### Review round ${(input.rounds.at(-1)?.round ?? 0) + 1} (rescue)`,
    input.where,
    "",
    "The review kept requesting changes and the card's fang could not satisfy it. You are a stronger AI in a clean session, taking this round's fix (a rescue round): this brief holds what you need, and no transcript of the earlier sessions. Read every unresolved finding and its evidence, fix the root cause, and keep the rest of the work. Your commits go on the card's existing branch and pull request. The review runs again on your change: rounds continue while the open findings fall, and two rounds without progress split the card.",
    "",
    `**Branch:** \`${input.branch}\``,
    `**Pull request:** ${input.pr === null ? "none yet" : `#${input.pr}`}`,
    `**Head commit:** \`${input.head}\``,
  ];
  lines.push(
    "",
    `**History:** the \`${HISTORY_TOOL}\` tool reads this card's recorded history (decisions, attempts, why it was blocked, CI evidence, review findings, sessions, one session's messages, events), page by page. Use it for what this brief omits or only sums up; it reads no other card.`,
  );
  for (const r of input.rounds) {
    lines.push("", `**Review round ${r.round} requested:**`);
    lines.push(...r.findings.map((f, i) => `${i + 1}. ${f}`));
  }
  const listed = numbersIn(input.rounds.flatMap((r) => r.findings).join("\n"));
  const others = input.unresolved.filter((f) => ![...numbersIn(f)].some((n) => listed.has(n)));
  if (others.length > 0) {
    lines.push("", "**Still unresolved from earlier reviews of this pull request:**");
    lines.push(...others.map((f, i) => `${i + 1}. ${f}`));
  }
  const must = lines.join("\n");
  const sections = input.sections.filter((s) => s.body !== "");
  // Every section starts as its reference alone; the room left then restores them, in order, whole or in part.
  const reference = (s: BriefSection) => heading(s).length + omitted(s, 0).length;
  let room = limit - must.length - sections.reduce((sum, s) => sum + reference(s), 0);
  let text = must;
  for (const s of sections) {
    const whole = heading(s).length + s.body.length;
    if (whole <= room + reference(s)) {
      room -= whole - reference(s);
      text += heading(s) + s.body;
      continue;
    }
    // A cut keeps the section's start and names the cursor the rest begins at.
    const note = omitted(s, 0).length + String(s.body.length).length + 1;
    const keep = Math.min(s.body.length - 1, room + reference(s) - heading(s).length - note);
    if (keep >= MIN_KEPT) {
      room = 0;
      text += `${heading(s)}${s.body.slice(0, keep)}\n${omitted(s, keep)}`;
      continue;
    }
    text += heading(s) + omitted(s, 0);
  }
  return text;
}
