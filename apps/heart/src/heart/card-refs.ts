import {
  type Card,
  isAmbiguousCardRef,
  isLegacyCardId,
  type Project,
  parseCardRef,
  type Resolution,
} from "@boros/shared";
import type { Heart } from "../heart";
import type { HeadAction } from "../sessions/protocol";

/**
 * Card references (ADR 0035, HEART-141): what a head action, a dependency or a CLI command names a card by — `#12`,
 * `repo#12` or an old `AREA-N` id — resolved to the card's own id before anything acts on it.
 */
export class HeartCardRefs {
  /**
   * The card `ref` names among a project's cards: by its issue, its id, or an old id that is its alias. An unknown
   * reference, or a bare `#12` two repositories have, is refused with the reason.
   */
  cardByRef(this: Heart, project: string, cards: readonly Card[], ref: string): Resolution<Card> {
    return this.cardAliases.resolve(project, cards, ref);
  }

  /** The id of the card `ref` names in the project (the CLI's card arguments); throws with why when none or two. */
  async cardId(this: Heart, projectSlug: string, ref: string): Promise<string> {
    return (await this.findCard(this.projects.get(projectSlug), ref)).id;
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
   * Listed cards whose dependencies name an old `AREA-N` id now the alias of a card read under its issue: the
   * dependency becomes that card's id, so the scheduler waits for the right card (ADR 0035).
   */
  canonicalDependencies(this: Heart, project: string, cards: Card[]): Card[] {
    const byAlias = new Map(cards.flatMap((c) => (c.alias ? [[c.alias, c.id] as const] : [])));
    const ids = new Set(cards.map((c) => c.id));
    const idOf = (d: string): string => {
      if (ids.has(d) || !isLegacyCardId(d)) return d;
      return byAlias.get(d) ?? this.cardAliases.idOf(project, d) ?? d;
    };
    return cards.map((c) => {
      const deps = [...new Set(c.dependsOn.map(idOf))];
      return deps.length === c.dependsOn.length && deps.every((d, i) => d === c.dependsOn[i])
        ? c
        : { ...c, dependsOn: deps };
    });
  }

  /** A head action with every existing card it names (`card`, `dependsOn`) as the card's id. */
  async resolveActionCards(this: Heart, projectSlug: string | null, action: HeadAction): Promise<HeadAction> {
    switch (action.action) {
      case "reply_fang":
      case "cancel_card":
      case "close_card":
      case "retry_card":
      case "keep_card": {
        const project = this.ownProject(projectSlug);
        return { ...action, card: (await this.findCard(project, action.card)).id };
      }
      case "update_card": {
        const project = this.ownProject(projectSlug);
        const card = (await this.findCard(project, action.card)).id;
        const { dependsOn } = action.changes;
        if (!dependsOn) return { ...action, card };
        const deps = this.dependencyIds(project.slug, await this.cards(project), dependsOn);
        return { ...action, card, changes: { ...action.changes, dependsOn: deps } };
      }
      case "promote_card": {
        const project = this.ownProject(projectSlug);
        const card = (await this.findCard(project, action.card)).id;
        const { dependsOn } = action.fields;
        if (!dependsOn) return { ...action, card };
        const deps = this.dependencyIds(project.slug, await this.cards(project), dependsOn);
        return { ...action, card, fields: { ...action.fields, dependsOn: deps } };
      }
      case "set_priority":
        return this.resolvePriorityCards(this.ownProject(projectSlug), action);
      default:
        return action;
    }
  }

  /**
   * set_priority's cards by their ids. A reference that names no card is left as written, so the action refuses it
   * with the others; an ambiguous one, or two references to one card, refuse it at once.
   */
  async resolvePriorityCards(
    this: Heart,
    project: Project,
    action: Extract<HeadAction, { action: "set_priority" }>,
  ): Promise<HeadAction> {
    const all = await this.cards(project);
    const cards = action.cards.map((c) => {
      const found = this.cardByRef(project.slug, all, c.card);
      if (found.ok) return { ...c, card: found.card.id };
      if (isAmbiguousCardRef(all, c.card)) throw new Error(`set_priority changed nothing: ${found.reason}`);
      return c;
    });
    const ids = cards.map((c) => c.card);
    const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (twice.length > 0)
      throw new Error(`set_priority changed nothing: ${[...new Set(twice)].join(", ")} named twice`);
    return { ...action, cards };
  }
}
