import { type Card, isAmbiguousCardRef, type Project, parseCardRef, type Resolution } from "@boros/shared";
import type { Heart } from "../heart";
import type { HeadAction } from "../sessions/protocol";

/**
 * Card references in dependencies (ADR 0035, HEART-141): `dependsOn` may name a card by `#12`, `repo#12` or an old
 * `AREA-N` id, resolved to the card's own id before the card is written or cached.
 */
export class HeartCardRefs {
  /**
   * The card `ref` names among a project's cards: by its issue, its id, or an old id that is its alias. An unknown
   * reference, or a bare `#12` two repositories have, is refused with the reason.
   */
  cardByRef(this: Heart, project: string, cards: readonly Card[], ref: string): Resolution<Card> {
    return this.cardAliases.resolve(project, cards, ref);
  }

  /**
   * Dependencies as the cards' own ids. `own` are names the caller resolves itself (a batch's placeholders and new
   * cards); a name that is no card is kept as written, for refuseDeadDependencies to refuse with its reason. Throws
   * when a bare `#12` matches cards of two repositories.
   */
  dependencyIds(
    this: Heart,
    project: string,
    cards: readonly Card[],
    dependsOn: readonly string[],
    own: ReadonlySet<string> = new Set(),
  ): string[] {
    const ids = dependsOn.map((d) => {
      if (own.has(d) || !parseCardRef(d)) return d;
      const found = this.cardByRef(project, cards, d);
      if (found.ok) return found.card.id;
      if (isAmbiguousCardRef(cards, d)) throw new Error(`dependsOn ${d}: ${found.reason}`);
      return d;
    });
    return [...new Set(ids)];
  }

  /**
   * Listed cards whose dependencies name another card by `#12`, `repo#12` or an old `AREA-N` id (one now the alias of
   * a card read under its issue): the dependency becomes that card's id, so every check waits for the right card
   * (ADR 0035). A reference that names no card, or two, stays as written: the scheduler's checks refuse it with why.
   */
  canonicalDependencies(this: Heart, project: string, cards: Card[]): Card[] {
    const ids = new Set(cards.map((c) => c.id));
    const idOf = (d: string): string => {
      if (ids.has(d) || !parseCardRef(d)) return d;
      const found = this.cardByRef(project, cards, d);
      if (found.ok) return found.card.id;
      return isAmbiguousCardRef(cards, d) ? d : (this.cardAliases.idOf(project, d) ?? d);
    };
    return cards.map((c) => {
      const deps = [...new Set(c.dependsOn.map(idOf))];
      return deps.length === c.dependsOn.length && deps.every((d, i) => d === c.dependsOn[i])
        ? c
        : { ...c, dependsOn: deps };
    });
  }

  /**
   * A head action as the heart runs it: the card it acts on (retry_card, cancel_card, update_card, promote_card,
   * reply_fang) and its dependencies (update_card's and promote_card's `dependsOn`) name existing cards by their ids,
   * however the head wrote them (`#12`, `repo#12`, an old `AREA-N` id; HEART-141, HEART-152). An unknown or ambiguous
   * reference throws with the reason, which the head is told. create_cards resolves its own dependencies in
   * createCards, next to its placeholders.
   */
  async resolveActionCards(this: Heart, projectSlug: string | null, sent: HeadAction): Promise<HeadAction> {
    if (!isRefAction(sent)) return sent;
    const project = this.ownProject(projectSlug);
    const { card, cards } = await this.actionCard(project, sent);
    const action = { ...sent, card: card.id };
    if (action.action === "update_card" && action.changes.dependsOn) {
      const deps = this.dependencyIds(project.slug, cards, action.changes.dependsOn);
      return { ...action, changes: { ...action.changes, dependsOn: deps } };
    }
    if (action.action === "promote_card" && action.fields.dependsOn) {
      const deps = this.dependencyIds(project.slug, cards, action.fields.dependsOn);
      return { ...action, fields: { ...action.fields, dependsOn: deps } };
    }
    return action;
  }

  /**
   * The card a head action names, with the cards it was found among. GitHub's issue list has once left out a card
   * that existed (findCard): before saying a card is missing, the list is read once more. A bare `#12` two
   * repositories have is refused at once, since a new read cannot tell them apart.
   */
  async actionCard(
    this: Heart,
    project: Project,
    action: { action: string; card: string },
  ): Promise<{ card: Card; cards: Card[] }> {
    const first = await this.cards(project);
    const found = this.cardByRef(project.slug, first, action.card);
    if (found.ok) return { card: found.card, cards: first };
    if (isAmbiguousCardRef(first, action.card))
      throw new Error(`${action.action} ${action.card}: ${found.reason}`);
    const cards = await this.cards(project);
    const again = this.cardByRef(project.slug, cards, action.card);
    if (!again.ok) throw new Error(`${project.slug} has no card ${action.card}`);
    this.d.log?.warn(`${project.slug}: the card list left out ${action.card}; it was there on a second read`);
    return { card: again.card, cards };
  }
}

/** The head actions whose `card` may be any card reference, resolved before they run (HEART-152). */
type RefAction = Extract<
  HeadAction,
  { action: "retry_card" | "cancel_card" | "update_card" | "promote_card" | "reply_fang" }
>;

const REF_ACTIONS: ReadonlySet<string> = new Set<RefAction["action"]>([
  "retry_card",
  "cancel_card",
  "update_card",
  "promote_card",
  "reply_fang",
]);

function isRefAction(action: HeadAction): action is RefAction {
  return REF_ACTIONS.has(action.action);
}
