import {
  type Card,
  type CardCost,
  type CardDetails,
  cardPriority,
  displayCardRef,
  type ServerMessage,
} from "@boros/shared";
import { COLUMN_LABEL } from "./backlog";
import { cardCostLines } from "./usage";

export interface Field {
  label: string;
  /** One entry per line; never empty. */
  values: string[];
  href?: string;
  /** Shown as a risk chip instead of its text. */
  risk?: Card["risk"];
}

export interface Section {
  title: string;
  fields: Field[];
}

const LANE: Record<NonNullable<Card["backlog"]>, string> = {
  "near-term": "Near-term",
  "long-term": "Long-term",
};
const NONE = "none";
const UNDEFINED = "not defined yet";

function field(label: string, values: Array<string | undefined>, empty = NONE): Field {
  const present = values.filter((v): v is string => Boolean(v));
  return { label, values: present.length > 0 ? present : [empty] };
}

/** Every field of a card, as the details modal lists them. */
export function cardSections(card: Card, singleRepo = false): Section[] {
  const lane = card.status === "backlog" ? LANE[card.backlog ?? "near-term"] : undefined;
  return [
    {
      title: "Card",
      fields: [
        field("ID", [displayCardRef(card.id, singleRepo)]),
        field("Title", [card.title]),
        field("Type", [card.type]),
        field("Repository", [card.repo]),
        { ...field("Risk", [card.risk]), risk: card.risk },
        field("Version", [card.version]),
        // The same for every type: the level orders cards first, then the rank (ADR 0070).
        field("Priority", [`${cardPriority(card)}${card.rank ? ` · rank ${card.rank}` : ""}`]),
        field("Status", [COLUMN_LABEL[card.status]]),
        field("Lane", [lane]),
        field("Description", [card.description]),
      ],
    },
    {
      title: "Plan",
      fields: [
        field("Depends on", card.dependsOn),
        field("Consumes", card.consumes),
        field("Produces", card.produces),
        field("Skills", card.skills),
        field("Write scope", card.writeScope, UNDEFINED),
        field("Acceptance", card.acceptance, UNDEFINED),
        field(
          "References",
          card.references.map((r) => `${r.github}@${r.sha.slice(0, 7)}: ${r.paths.join(", ")}`),
        ),
        { ...field("Issue", [card.issue && `#${card.issue.number}`]), href: card.issue?.url },
      ],
    },
  ];
}

/** The live part of the modal. */
export function liveFields(d: CardDetails, cost?: CardCost): Field[] {
  const spent = field("Cost", cardCostLines(cost));
  if (!d.fang) return [field("Fang", [], "not started"), spent];
  const tokens = d.tokens === null ? "none reported" : d.tokens.toLocaleString("en");
  return [
    field("Tokens", [tokens]),
    spent,
    field("Waiting for an answer", [d.question ?? undefined]),
    field("Last error", [d.error ?? undefined]),
    field("Last report", [d.report ?? undefined]),
    field("Changed files", d.changedFiles ?? [], d.changedFiles ? NONE : "no worktree"),
  ];
}

export type CardAction = "lick" | "bite" | "approve" | "retry" | "github";

/** The buttons of a card, on the board and in its modal. */
export function cardActions(card: Pick<Card, "status" | "issue">): CardAction[] {
  const byStatus: Partial<Record<Card["status"], CardAction>> = {
    backlog: "lick",
    ready: "bite",
    awaiting_approval: "approve",
    blocked: "retry",
  };
  const action = byStatus[card.status];
  return [...(action ? [action] : []), ...(card.issue ? (["github"] as const) : [])];
}

/** A modal dialog receives the taps on its backdrop itself; taps on its content come from a child. */
export function isOutsideTap(event: { target: unknown; currentTarget: unknown }): boolean {
  return event.target === event.currentTarget;
}

/** Whether a push from the heart may have changed the live state of a card of this project. */
export function changesCardDetails(msg: ServerMessage, project: string, fang: string | null): boolean {
  switch (msg.type) {
    case "card.updated":
      return msg.project === project;
    case "session.updated":
      return msg.session.project === project;
    case "chat.message":
      return msg.message.sessionId === fang;
    default:
      return false;
  }
}
