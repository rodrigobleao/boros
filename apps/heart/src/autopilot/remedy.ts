import type { Card, Project } from "@boros/shared";
import { z } from "zod";
import { cardFacts, type JudgeAsk } from "../judge/judge";
import type { SessionManager } from "../sessions/manager";
import type { JudgeAnswer } from "../sessions/protocol";

/**
 * The two steps between a rung coming due and the autopilot applying it (FIX-61, ADR 0069):
 *
 * 1. **Rescue remedy choice** — a read-only session on the `rescue` role reads the card and its stop reason and
 *    proposes a remedy among the rungs still open to the card, or asking the user.
 * 2. **Judge approval** — the judge approves the proposal, or denies it (the default rung applies), or leaves it to
 *    the user (the one needs_decision question).
 *
 * Neither step ever waits for the user: a step that fails or answers nothing falls back to the default rung.
 */

/** A remedy the rescue may propose: a rung of the ladder, or asking the user. */
export const REMEDIES = ["rewrite", "split", "cancel", "ask"] as const;
export type Remedy = (typeof REMEDIES)[number];

export interface Proposal {
  remedy: Remedy;
  reason: string;
}

/** What the judge made of a proposal. */
export type Approval =
  | { verdict: "approved"; why: string }
  | { verdict: "denied"; why: string }
  | { verdict: "user"; why: string };

/** Everything the rescue and the judge are told about one climb. */
export interface RemedyAsk {
  project: Project;
  card: Card;
  situation: string;
  /** The card's stop reason. */
  why: string;
  /** The remedies the rescue may propose: the rungs at or above the default one, and `ask`. */
  allowed: Remedy[];
  /** The rung the ladder applies when no proposal is approved. */
  fallback: Remedy;
}

const RemedyBlock = z.object({
  remedy: z.enum(REMEDIES),
  reason: z.string().trim().min(1).max(2_000),
});

const FENCE = /```boros-remedy\s*\n([\s\S]*?)```/g;

/** The last boros-remedy block of a rescue's answer, or null when there is none or it is not valid. */
export function parseRemedy(text: string): Proposal | null {
  let last: string | null = null;
  for (const m of text.matchAll(FENCE)) last = m[1] ?? null;
  if (last === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(last);
  } catch {
    return null;
  }
  const r = RemedyBlock.safeParse(raw);
  return r.success ? r.data : null;
}

const DESCRIBE: Record<Remedy, string> = {
  rewrite: "rewrite: retry the card on its branch with a brief rewritten from the stop reason",
  split: "split: split the card into smaller cards with the replan routine",
  cancel: "cancel: cancel the card with the reason recorded; its branch keeps the work",
  ask: "ask: ask the user one question, when only a person can unblock the card",
};

/** The rescue's prompt: the card, why it stopped, and the remedies it may choose from. */
export function rescuePrompt(ask: RemedyAsk): string {
  return [
    "You are the boros rescue for a blocked card. Its automatic retries are used up and nobody will look at it: choose the remedy that most likely ends it merged, or ends it cleanly.",
    "",
    cardFacts(ask.card),
    "",
    `### Why it stopped (\`${ask.situation}\`)`,
    ask.why,
    "",
    "### Remedies you may choose",
    ...ask.allowed.map((r) => `- ${DESCRIBE[r]}${r === ask.fallback ? " (the default)" : ""}`),
    "",
    "Choose `ask` only when no other remedy can work without a person. Read the repository if it helps; change nothing.",
    'Finish with the boros-remedy block: ```boros-remedy\n{"remedy": "<one of the remedies above>", "reason": "<why, in one or two sentences>"}\n```',
  ].join("\n");
}

/** The judge's question about a proposal: approve it, or keep the default rung. */
export function approvalQuestion(ask: RemedyAsk, proposal: Proposal): JudgeAsk {
  const options = [`Approve: ${proposal.remedy}`];
  if (proposal.remedy !== ask.fallback) options.push(`Deny: ${ask.fallback} instead`);
  return {
    project: ask.project,
    card: ask.card,
    risk: ask.card.risk,
    questions: [
      {
        id: "remedy",
        kind: "autopilot-remedy",
        text: `${ask.card.id} is blocked for \`${ask.situation}\` with no automatic retry left. The rescue proposes to ${DESCRIBE[proposal.remedy]}.\n\nApprove the remedy, or deny it so the autopilot applies its default (${ask.fallback}).`,
        // The stop reason and the rescue's own words: a "force push" quoted there is not an action to approve.
        context: `Why the card stopped: ${ask.why.slice(0, 600)}\nThe rescue's reason: ${proposal.reason}`,
        options,
        recommended: options[0],
      },
    ],
  };
}

/** What a judge's answer means for the proposal. No verdict, or a research verdict, is a denial: nothing waits. */
export function approvalOf(answer: JudgeAnswer | undefined): Approval {
  if (!answer) return { verdict: "denied", why: "the judge gave no verdict" };
  if (answer.verdict === "user") return { verdict: "user", why: answer.why || "only the user decides" };
  if (answer.verdict === "deny") return { verdict: "denied", why: answer.why };
  if (answer.verdict === "research") return { verdict: "denied", why: "the judge could not decide at once" };
  return /^approve/i.test(answer.choice)
    ? { verdict: "approved", why: answer.rationale }
    : { verdict: "denied", why: answer.rationale };
}

export interface RescueSessionDeps {
  sessions: Pick<SessionManager, "start" | "send" | "end">;
  warn: (message: string) => void;
}

/**
 * Ask a read-only rescue session for a remedy. Null when it gives none among the allowed ones, or fails: the
 * ladder then proposes its default rung.
 */
export async function proposeRemedy(d: RescueSessionDeps, ask: RemedyAsk): Promise<Proposal | null> {
  const repo = ask.project.repos.find((r) => r.name === ask.card.repo) ?? ask.project.repos[0];
  if (!repo) return null;
  let session: { id: string } | null = null;
  try {
    session = d.sessions.start({
      project: ask.project.slug,
      kind: "judge",
      role: "rescue",
      risk: ask.card.risk,
      title: `Autopilot rescue ${ask.card.id}`,
      cardId: ask.card.id,
      cwd: repo.path,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
    const turn = await d.sessions.send(session.id, rescuePrompt(ask), "heart");
    if (turn.isError || turn.quota) return null;
    const proposal = parseRemedy(turn.text);
    return proposal && ask.allowed.includes(proposal.remedy) ? proposal : null;
  } catch (e) {
    d.warn(`the autopilot's rescue of ${ask.card.id} failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  } finally {
    if (session) d.sessions.end(session.id);
  }
}
