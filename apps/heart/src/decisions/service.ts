import { type Card, type Decision, DecisionKind, type Project, type Risk } from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import type { JudgeQuestion } from "../judge/judge";
import type { Instructions } from "../sessions/instructions";
import type { SessionManager, TurnResult } from "../sessions/manager";
import { type FangReport, type JudgeAnswer, parseResearch, type ResearchAnswer } from "../sessions/protocol";
import { decisionComment, preferencesBrief, resumeMessage } from "./format";
import type { DecisionLedger, NewDecision } from "./ledger";

/** Tokens a research session may spend before it must settle on its best answer so far. */
export const RESEARCH_TOKEN_CAP = 150_000;

/** How often a research refused for quota tries again, in case the provider reset the window early. */
export const RESEARCH_QUOTA_RETRY_MS = 15 * 60_000;
/** Extra wait after a window's reset time, as the runner gives its cards. */
const QUOTA_MARGIN_MS = 60_000;

function sleep(ms: number): Promise<void> {
  // Unreferenced: a waiting research never keeps a stopping heart alive.
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

export interface DecisionServiceDeps {
  ledger: DecisionLedger;
  sessions: Pick<SessionManager, "start" | "send" | "end">;
  instructions: Pick<Instructions, "research">;
  backend: Pick<CardsBackend, "comment" | "createCard" | "listCards">;
  project: (slug: string) => Project;
  /** The project's decisions changed. */
  publish: (project: string) => void;
  /** Where failures that must not stop a card are reported. */
  warn: (message: string) => void;
  defaultTokenBudget: () => number;
  tokenCap?: number;
  /** How a research refused for quota waits. Tests replace it. */
  wait?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/** The card id of decisions taken for a head chat's interview, which belong to no card. */
export const INTERVIEW = "interview";

/** A fang's question (or an interview's), with what a research session needs to answer it. */
export interface ResearchAsk {
  project: Project;
  /** Null for a head chat's interview question. */
  card: Card | null;
  risk: Risk;
  /** The card's worktree (or the project's checkout): the research session reads it and never writes. */
  worktree: string;
  readDirs: string[];
  brief: string;
  report: FangReport;
}

function kindOf(value: string | undefined): string | undefined {
  const r = DecisionKind.safeParse(value ?? "");
  return r.success ? r.data : undefined;
}

/** "choice — why" as fangs write their decisions. */
function splitDecision(text: string): { choice: string; why: string } {
  const m = /^(.+?)\s+(?:—|–|--|-)\s+(.+)$/s.exec(text.trim());
  return m?.[1] && m[2] ? { choice: m[1].trim(), why: m[2].trim() } : { choice: text.trim(), why: "" };
}

/**
 * Researched autonomous decisions (ADR 0025): a fang's question is answered by a research session instead of the
 * user, stored as a provisional link of its card and posted on its issue. The user accepts or swaps it later; a swap
 * becomes a backlog card and a preference for later research of the same kind.
 */
export class DecisionService {
  /** Decisions whose swap is waiting for its backlog card. */
  private swapping = new Set<string>();

  constructor(private readonly d: DecisionServiceDeps) {}

  private now(): Date {
    return (this.d.now ?? (() => new Date()))();
  }

  get ledger(): DecisionLedger {
    return this.d.ledger;
  }

  /** Research a fang's question and store the decision. Resolves with the message that resumes the fang. */
  async research(ask: ResearchAsk): Promise<{ decision: Decision; message: string }> {
    const { project, card, report } = ask;
    const kind = kindOf(report.kind);
    const cap = this.d.tokenCap ?? RESEARCH_TOKEN_CAP;
    const question = report.question ?? report.summary;
    const session = this.d.sessions.start({
      project: project.slug,
      kind: "research",
      role: "planning",
      risk: ask.risk,
      title: `Research ${card?.id ?? "interview"}`,
      cardId: card?.id ?? null,
      cwd: ask.worktree,
      // Never writes: the checkout is read-only, and only the runtime's web tools reach the network.
      level: "investigator",
      instructions: this.d.instructions.research(ask.brief),
      readDirs: ask.readDirs,
      skillDirs: [],
      allowWebSearch: true,
    });
    let answer: ResearchAnswer | null = null;
    let capped = false;
    try {
      const prompt = [
        card ? `The fang of ${card.id} asks (${report.status}):` : "The project's head asks the user:",
        question,
        ...(report.options && report.options.length > 0
          ? ["", "Its options:", ...report.options.map((o, i) => `${i + 1}. ${o}`)]
          : []),
        ...(report.recommendation ? ["", `It recommends: ${report.recommendation}`] : []),
        ...(report.summary !== question ? ["", `Its summary: ${report.summary}`] : []),
        ...(kind ? ["", `Kind: ${kind}`] : []),
        "",
        preferencesBrief(this.d.ledger.preferences(kind)),
        "",
        `Research it within ${cap} tokens and finish with the boros-decision block.`,
      ].join("\n");
      let turn = await this.send(session.id, prompt);
      answer = turn.isError ? null : parseResearch(turn.text);
      capped = turn.tokens >= cap;
      if (!answer && !capped) {
        turn = await this.send(
          session.id,
          "Finish now with the boros-decision block, with your best answer so far.",
        );
        answer = turn.isError ? null : parseResearch(turn.text);
        capped = turn.tokens >= cap;
      }
    } catch (e) {
      this.d.warn(
        `research for ${card?.id ?? INTERVIEW} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      this.d.sessions.end(session.id);
    }
    const decided = answer ? this.fromAnswer(ask, answer, kind, capped) : this.fallback(ask, kind, capped);
    const decision = this.d.ledger.record(decided);
    await this.post(project, card, decision);
    return { decision, message: resumeMessage(decision) };
  }

  /**
   * A turn of a research session. A refusal for quota answers nothing, so it never becomes a decision: wait for the
   * window to reset (or the next retry), then send the same message again (principle 5).
   */
  private async send(sessionId: string, message: string): Promise<TurnResult> {
    for (;;) {
      const turn = await this.d.sessions.send(sessionId, message, "heart");
      if (!turn.quota) return turn;
      const resets = turn.quota.resetsAt ? Date.parse(turn.quota.resetsAt) : Number.NaN;
      const untilReset = Number.isFinite(resets)
        ? Math.max(0, resets - this.now().getTime()) + QUOTA_MARGIN_MS
        : RESEARCH_QUOTA_RETRY_MS;
      await (this.d.wait ?? sleep)(Math.min(untilReset, RESEARCH_QUOTA_RETRY_MS));
    }
  }

  private fromAnswer(
    ask: ResearchAsk,
    a: ResearchAnswer,
    kind: string | undefined,
    capped: boolean,
  ): NewDecision {
    return {
      project: ask.project.slug,
      card: ask.card?.id ?? INTERVIEW,
      kind: kind ?? kindOf(a.kind) ?? "general",
      question: ask.report.question ?? a.question ?? ask.report.summary,
      options: a.options,
      choice: a.choice,
      rationale: capped ? `${a.rationale} (The research stopped at its token cap.)` : a.rationale,
      sources: a.sources,
      confidence: capped ? "low" : a.confidence,
      reversalCost: a.reversalCost,
      door: a.door,
      status: "provisional",
      origin: "research",
    };
  }

  /** No usable answer: the fang's own recommendation (or first option) stands, with low confidence. */
  private fallback(ask: ResearchAsk, kind: string | undefined, capped: boolean): NewDecision {
    const { report } = ask;
    const given = (report.options ?? []).filter((o) => o.trim() !== "");
    const options =
      given.length >= 2
        ? given
        : [
            report.recommendation ?? given[0] ?? "Proceed with the fang's own best judgement",
            "Wait for the user",
          ];
    const recommended = report.recommendation
      ? (options.find((o) => o.trim().toLowerCase() === report.recommendation?.trim().toLowerCase()) ??
        report.recommendation)
      : options[0];
    return {
      project: ask.project.slug,
      card: ask.card?.id ?? INTERVIEW,
      kind: kind ?? "general",
      question: report.question ?? report.summary,
      options,
      choice: recommended ?? options[0] ?? "Proceed",
      rationale: capped
        ? "The research stopped at its token cap before it settled; the fang's recommendation stands."
        : "The research gave no usable answer; the fang's recommendation stands.",
      sources: [],
      confidence: "low",
      reversalCost: "medium",
      door: "two-way",
      status: "provisional",
      origin: "research",
    };
  }

  /** The judge decided a question directly: a provisional link of its card (or of the interview). */
  async recordJudged(
    project: Project,
    card: Card | null,
    question: JudgeQuestion,
    answer: Extract<JudgeAnswer, { verdict: "decide" }>,
  ): Promise<Decision> {
    const options = question.options.filter((o) => o.trim() !== "");
    const decision = this.d.ledger.record({
      project: project.slug,
      card: card?.id ?? INTERVIEW,
      kind: kindOf(question.kind) ?? "general",
      question: question.text,
      options: options.length > 0 ? options : [answer.choice],
      choice: answer.choice,
      rationale: answer.rationale,
      sources: [],
      confidence: answer.confidence,
      reversalCost: answer.reversalCost,
      door: answer.door,
      status: "provisional",
      origin: "judge",
    });
    await this.post(project, card, decision);
    return decision;
  }

  /** The decisions a card stands on now (none swapped away), for its pull request. */
  assumptions(projectSlug: string, card: string): Decision[] {
    return this.d.ledger.list(projectSlug, card).filter((d) => !d.supersededBy);
  }

  /** A fang's final report lists its decisions: each becomes a provisional link of the card, once. */
  async recordReported(project: Project, card: Card, decisions: string[]): Promise<Decision[]> {
    const stored: Decision[] = [];
    for (const text of decisions) {
      if (text.trim() === "" || this.d.ledger.has(project.slug, card.id, text.trim())) continue;
      const { choice, why } = splitDecision(text);
      const decision = this.d.ledger.record({
        project: project.slug,
        card: card.id,
        kind: "implementation",
        question: text.trim(),
        options: [choice],
        choice,
        rationale: why,
        sources: [],
        confidence: "medium",
        reversalCost: "low",
        door: "two-way",
        status: "provisional",
        origin: "report",
      });
      await this.post(project, card, decision);
      stored.push(decision);
    }
    return stored;
  }

  list(projectSlug: string, card?: string): Decision[] {
    this.d.project(projectSlug);
    return this.d.ledger.list(projectSlug, card);
  }

  accept(id: string): Decision {
    const decision = this.d.ledger.accept(id);
    this.d.publish(decision.project);
    return decision;
  }

  /**
   * The user swaps a decision: the new one supersedes it, and a near-term backlog card is created to implement it.
   * The card is created first and the swap is stored only once it exists, so a failing backend leaves the decision
   * as it was and the swap can be tried again.
   */
  async swap(id: string, option?: string): Promise<{ old: Decision; replacement: Decision; card: Card }> {
    const current = this.d.ledger.get(id);
    if (!current) throw new Error(`no decision ${id}`);
    const project = this.d.project(current.project);
    if (this.swapping.has(id)) throw new Error(`${id} is being swapped already`);
    const chosen = this.d.ledger.swapTarget(id, option);
    this.swapping.add(id);
    try {
      const cards = await this.d.backend.listCards(project);
      const origin = cards.find((c) => c.id === current.card);
      const n = Math.max(0, ...cards.map((c) => Number(/^DEC-(\d+)$/.exec(c.id)?.[1] ?? 0))) + 1;
      const draft: Card = {
        id: `DEC-${n}`,
        title: `Swap ${current.id}: ${chosen}`.slice(0, 120),
        project: project.slug,
        repo: origin?.repo ?? project.repos[0]?.name ?? "",
        type: "refactor",
        risk: "low",
        status: "backlog",
        backlog: "near-term",
        version: origin?.version ?? "v1",
        priorityCritical: false,
        skills: [],
        dependsOn: [],
        consumes: [],
        produces: [],
        writeScope: [],
        acceptance: [],
        references: [],
        tokenBudget: this.d.defaultTokenBudget(),
        description: [
          `The user swapped decision ${current.id} of ${current.card}.`,
          `Question: ${current.question}`,
          `Was: ${current.choice}`,
          `Now: ${chosen}`,
          "Implement the new choice where the old one was built.",
        ].join("\n"),
        createdAt: this.now().toISOString(),
      };
      const card = await this.d.backend.createCard(project, draft).catch((e: unknown) => {
        throw new Error(
          `${id} was not swapped: its backlog card could not be created (${e instanceof Error ? e.message : String(e)})`,
        );
      });
      const { old, replacement } = this.d.ledger.swap(id, chosen, card.id);
      if (origin) await this.post(project, origin, replacement);
      else this.d.publish(project.slug);
      return { old, replacement, card };
    } finally {
      this.swapping.delete(id);
    }
  }

  /** Every stored decision goes on its card's issue; nothing is written into the project's repository. */
  private async post(project: Project, card: Card | null, decision: Decision): Promise<void> {
    if (!card) {
      this.d.publish(project.slug);
      return;
    }
    await this.d.backend
      .comment(project, card, decisionComment(decision))
      .catch((e) =>
        this.d.warn(
          `could not post ${decision.id} on ${card.id}: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    this.d.publish(project.slug);
  }
}
