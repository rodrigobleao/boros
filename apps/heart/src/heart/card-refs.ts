import { type Card, isAmbiguousCardRef, parseCardRef, type Resolution } from "@boros/shared";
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
   * A head action whose dependencies (update_card's and promote_card's `dependsOn`) name existing cards by their ids,
   * however the head wrote them. create_cards resolves its own in createCards, next to its placeholders.
   */
  async resolveActionCards(this: Heart, projectSlug: string | null, action: HeadAction): Promise<HeadAction> {
    if (action.action === "update_card" && action.changes.dependsOn) {
      const project = this.ownProject(projectSlug);
      const deps = this.dependencyIds(project.slug, await this.cards(project), action.changes.dependsOn);
      return { ...action, changes: { ...action.changes, dependsOn: deps } };
    }
    if (action.action === "promote_card" && action.fields.dependsOn) {
      const project = this.ownProject(projectSlug);
      const deps = this.dependencyIds(project.slug, await this.cards(project), action.fields.dependsOn);
      return { ...action, fields: { ...action.fields, dependsOn: deps } };
    }
    return action;
  }
}
