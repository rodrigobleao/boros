import { Decision } from "@boros/shared";
import type { Db } from "../db/database";

/** What a new decision needs; the ledger gives it its id, date and links. */
export type NewDecision = Omit<Decision, "id" | "createdAt" | "supersedes" | "supersededBy" | "swapCard">;

/** A user's swap, read back as a preference for later decisions of the same kind. */
export interface LearnedPreference {
  kind: string;
  question: string;
  rejected: string;
  preferred: string;
}

interface Row {
  json: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The decision ledger (ADR 0025), in the heart's database: never in a project's repository. A record never changes
 * once stored, except its status (accept), the link to the decision that superseded it, and a swap's backlog card.
 */
export class DecisionLedger {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  record(input: NewDecision): Decision {
    return this.db.tx(() => this.insert(input, null));
  }

  private insert(input: NewDecision, supersedes: string | null): Decision {
    const next = (
      this.db.get<{ n: number }>("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM decisions")?.n ?? 1
    ).toString();
    const options = input.options.some((o) => same(o, input.choice))
      ? input.options
      : [input.choice, ...input.options];
    const decision = Decision.parse({
      ...input,
      options,
      id: `D-${next}`,
      supersedes,
      supersededBy: null,
      swapCard: null,
      createdAt: this.now().toISOString(),
    });
    this.db.run(
      "INSERT INTO decisions (id, project, card_id, kind, json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      decision.id,
      decision.project,
      decision.card,
      decision.kind,
      JSON.stringify(decision),
      decision.createdAt,
    );
    return decision;
  }

  get(id: string): Decision | null {
    const row = this.db.get<Row>("SELECT json FROM decisions WHERE id = ?", id);
    return row ? Decision.parse(JSON.parse(row.json)) : null;
  }

  /** A project's decisions, or one card's, oldest first. */
  list(project: string, card?: string): Decision[] {
    const rows = card
      ? this.db.all<Row>(
          "SELECT json FROM decisions WHERE project = ? AND card_id = ? ORDER BY seq",
          project,
          card,
        )
      : this.db.all<Row>("SELECT json FROM decisions WHERE project = ? ORDER BY seq", project);
    return rows.map((r) => Decision.parse(JSON.parse(r.json)));
  }

  /** Whether a card already holds a decision with this question (a fang repeats its decisions every round). */
  has(project: string, card: string, question: string): boolean {
    return this.list(project, card).some((d) => same(d.question, question));
  }

  accept(id: string): Decision {
    const d = this.require(id);
    if (d.supersededBy) throw new Error(`${id} was swapped for ${d.supersededBy}: accept that one instead`);
    if (d.status === "accepted") return d;
    return this.save({ ...d, status: "accepted" });
  }

  /**
   * The option a swap of this decision would choose, or why it cannot be swapped. Changes nothing, so a caller can
   * prepare what the swap needs (its backlog card) before the swap is stored.
   */
  swapTarget(id: string, option?: string): string {
    const old = this.require(id);
    if (old.supersededBy) throw new Error(`${id} was already swapped for ${old.supersededBy}: swap that one`);
    const others = old.options.filter((o) => !same(o, old.choice));
    if (!option && others.length !== 1)
      throw new Error(
        others.length === 0
          ? `${id} has no other option: name the one to swap to`
          : `${id} has ${others.length} other options: name one (${others.join(" | ")})`,
      );
    const chosen = option ? (old.options.find((o) => same(o, option)) ?? option.trim()) : others[0];
    if (!chosen || same(chosen, old.choice)) throw new Error(`${id} already chose "${old.choice}"`);
    return chosen;
  }

  /**
   * Replace a decision with another option. The new record supersedes the old one and both link to each other;
   * the old one is otherwise left as it was. Without an option, the other one of a two-option decision is taken.
   * `swapCard` is the backlog card that implements it, stored with the new record in the same transaction.
   */
  swap(id: string, option?: string, swapCard?: string): { old: Decision; replacement: Decision } {
    const chosen = this.swapTarget(id, option);
    const old = this.require(id);
    return this.db.tx(() => {
      const replacement = this.insert(
        {
          project: old.project,
          card: old.card,
          kind: old.kind,
          question: old.question,
          options: old.options.some((o) => same(o, chosen)) ? old.options : [...old.options, chosen],
          choice: chosen,
          rationale: `Swapped by the user from "${old.choice}".`,
          sources: [],
          confidence: "high",
          reversalCost: old.reversalCost,
          door: old.door,
          status: "accepted",
          origin: "swap",
        },
        old.id,
      );
      if (swapCard) this.save({ ...replacement, swapCard });
      const linked = this.save({ ...old, supersededBy: replacement.id });
      return { old: linked, replacement: swapCard ? { ...replacement, swapCard } : replacement };
    });
  }

  /** The user's swaps, as preferences: of one kind, or all of them (newest first) when no kind is known. */
  preferences(kind?: string, limit = 10): LearnedPreference[] {
    const rows = kind
      ? this.db.all<Row>("SELECT json FROM decisions WHERE kind = ? ORDER BY seq DESC", kind)
      : this.db.all<Row>("SELECT json FROM decisions ORDER BY seq DESC");
    const all = rows.map((r) => Decision.parse(JSON.parse(r.json)));
    return all
      .filter((d) => d.origin === "swap" && d.supersedes)
      .flatMap((d) => {
        const old = this.get(d.supersedes ?? "");
        return old ? [{ kind: d.kind, question: d.question, rejected: old.choice, preferred: d.choice }] : [];
      })
      .slice(0, limit);
  }

  private require(id: string): Decision {
    const d = this.get(id);
    if (!d) throw new Error(`no decision ${id}`);
    return d;
  }

  private save(d: Decision): Decision {
    const parsed = Decision.parse(d);
    this.db.run("UPDATE decisions SET json = ? WHERE id = ?", JSON.stringify(parsed), parsed.id);
    return parsed;
  }
}
