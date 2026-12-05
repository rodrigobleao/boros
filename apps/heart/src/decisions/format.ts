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
