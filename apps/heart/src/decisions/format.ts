import { type Decision, decisionState } from "@boros/shared";
import type { LearnedPreference } from "./ledger";

/** A decision as posted on its card's issue: the ledger's only trace outside the heart (ADR 0025). */
export function decisionComment(d: Decision): string {
  const title =
    d.origin === "swap"
      ? `### boros decision ${d.id} (swap of ${d.supersedes ?? "?"})`
      : `### boros decision ${d.id} (${d.status})`;
  return [
    title,
    "",
    `**Question:** ${d.question}`,
    "",
    "**Options**",
    ...d.options.map((o) => `- ${o === d.choice ? `**${o}** (chosen)` : o}`),
    "",
    `**Why:** ${d.rationale || "no rationale was given."}`,
    "",
    `Confidence: ${d.confidence} · Reversal cost: ${d.reversalCost} · Door: ${d.door} · Kind: ${d.kind}`,
    ...(d.sources.length > 0 ? ["", "**Sources**", ...d.sources.map((s) => `- ${s}`)] : []),
    ...(d.swapCard ? ["", `Implemented by backlog card ${d.swapCard}.`] : []),
    "",
    d.origin === "swap"
      ? "Chosen by the user."
      : `Accept or swap it with \`boros decisions accept ${d.id}\` / \`boros decisions swap ${d.id} [option]\` or in the boros app.`,
  ].join("\n");
}

/** What the fang is told after a research session decided its question. */
export function resumeMessage(d: Decision): string {
  return [
    `boros researched your question instead of asking the user, and decided provisionally (decision ${d.id}, confidence ${d.confidence}):`,
    d.choice,
    "",
    `Why: ${d.rationale}`,
    "",
    "The user may swap this decision later; it is recorded on the card's issue, never in the repository. Continue the card with this choice and finish with the boros-report block.",
  ].join("\n");
}

/** One line per decision, for the terminal (`boros decisions <project>`). */
export function decisionLines(decisions: Decision[]): string {
  if (decisions.length === 0) return "no decisions";
  return decisions
    .map((d) => {
      const sources = d.sources.length > 0 ? ` · ${d.sources.length} source(s)` : "";
      const links = [d.supersedes ? `swaps ${d.supersedes}` : "", d.supersededBy ? `→ ${d.supersededBy}` : ""]
        .filter(Boolean)
        .join(" ");
      return `${d.id}  ${d.card}  ${decisionState(d)}  ${d.confidence}  ${d.choice}${sources}${links ? `  (${links})` : ""}\n      ${d.question}`;
    })
    .join("\n");
}

/** The user's earlier swaps, given to a research session as preferences. */
export function preferencesBrief(prefs: LearnedPreference[]): string {
  if (prefs.length === 0) return "";
  return [
    "### Learned preferences",
    "The user swapped these earlier decisions. Weigh them as the user's preferences for decisions of the same kind:",
    ...prefs.map(
      (p) => `- [${p.kind}] ${p.question}: the user rejected "${p.rejected}" for "${p.preferred}".`,
    ),
  ].join("\n");
}

/** What the fang is told after the judge decided its question directly. */
export function judgedMessage(d: Decision): string {
  return [
    `boros's judge decided your question instead of asking the user, provisionally (decision ${d.id}, confidence ${d.confidence}):`,
    d.choice,
    "",
    `Why: ${d.rationale}`,
    "",
    "The user may swap this decision later; it is recorded on the card's issue, never in the repository. Continue the card with this choice and finish with the boros-report block.",
  ].join("\n");
}

/** What the fang is told when the judge denied its request. */
export function deniedMessage(why: string): string {
  return [
    "boros's judge denied your request:",
    why,
    "",
    "Do not wait for it: continue the card within its write scope and recorded decisions without it, or ask again only with a different, smaller question. Finish with the boros-report block.",
  ].join("\n");
}

/** What the fang is told when its card was denied too often: it proposes a split instead of asking again. */
export function splitMessage(why: string): string {
  return [
    "boros's judge denied this card's requests too often, so the card stops asking and is split instead.",
    `Last denial: ${why}`,
    "",
    'Finish now with a boros-report block with "status": "blocked" whose "summary" proposes how to split this card into smaller cards: for each one its title, what it delivers and its write scope. Keep the work you did; do not ask another question.',
  ].join("\n");
}

/** A card's decisions as its pull request lists them: each assumption with its link id. */
export function assumptionLines(decisions: Decision[]): string[] {
  return decisions.map(
    (d) =>
      `- ${d.id} (${d.status}, ${d.origin}, confidence ${d.confidence}): ${d.choice}${d.question !== d.choice ? ` — for: ${d.question.replace(/\s+/g, " ").slice(0, 200)}` : ""}`,
  );
}
