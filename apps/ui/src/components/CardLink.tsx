import { displayCardRef, resolveCardRef } from "@boros/shared";
import { useLocation } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { approveMerge, biteCard } from "../lib/board-actions";
import { useBoardView, useOptimisticBoard } from "../lib/board-react";
import {
  CardSelection,
  cardHref,
  focusBack,
  followCardLink,
  type Opener,
  splitCardIds,
} from "../lib/card-link";
import { useCards } from "../lib/hooks";
import { useSingleRepo } from "../lib/project";
import { CardDetailsModal } from "./CardDetails";

export interface CardLinking {
  project: string;
  /** Whether `ref` (as written: `#12`, `repo#12`, an old id) names a card of the project. */
  exists: (ref: string) => boolean;
  /** The card's id for a reference as written; the reference itself when it names no card. */
  idOf: (ref: string) => string;
  /** How the project shows the card: `#12` or `repo#12`. */
  show: (id: string) => string;
  open: (id: string, opener: Opener | null) => void;
}

const CardLinkingContext = createContext<CardLinking | null>(null);

/** Null outside `CardLinks`, and where no project says whose cards the ids are. */
export const useCardLinking = (): CardLinking | null => useContext(CardLinkingContext);

export function CardAnchor({ linking, id }: { linking: CardLinking; id: string }) {
  const card = linking.idOf(id);
  return (
    <a
      href={cardHref(linking.project, card)}
      aria-haspopup="dialog"
      className="card-link"
      onClick={(e) => {
        const opener = e.currentTarget;
        followCardLink(e, () => linking.open(card, opener));
      }}
    >
      {linking.show(card)}
    </a>
  );
}

/** Plain text with the ids of existing cards as links. */
export function CardText({ text }: { text: string }) {
  const linking = useCardLinking();
  if (!linking) return text;
  return splitCardIds(text, linking.exists).map((s, i) =>
    s.type === "card" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: static split of one text
      <CardAnchor key={i} linking={linking} id={s.id} />
    ) : (
      s.text
    ),
  );
}

/** The card's modal, over whatever the link was in. */
function LinkedCard({
  project,
  id,
  opener,
  onClose,
}: {
  project: string;
  id: string;
  opener: Opener | null;
  onClose: () => void;
}) {
  const cards = useCards(project);
  const optimistic = useOptimisticBoard();
  const view = useBoardView(optimistic.board, project, cards.data);
  // Looked up on every render, so the modal follows the board's updates.
  const card = view.cards.find((c) => c.id === id);
  // Runs once the dialog has left the page: until then everything behind it cannot take focus.
  useEffect(() => () => focusBack(opener), [opener]);
  if (!card) return null;
  return (
    <CardDetailsModal
      key={`${project}/${id}`}
      project={project}
      card={card}
      onClose={onClose}
      onLeave={onClose}
      onBite={() => void biteCard(optimistic, project, id)}
      onApprove={() => void approveMerge(optimistic, project, id)}
    />
  );
}

/**
 * Makes the card ids written inside it links to the project's cards. The modal is a sibling of the children, never
 * inside a dialog among them, so its keys and clicks are its own.
 */
export function CardLinks({
  project,
  selection: given,
  children,
}: {
  project: string | null;
  selection?: CardSelection;
  children: ReactNode;
}) {
  const [selection] = useState(() => given ?? new CardSelection());
  const selected = useSyncExternalStore(selection.subscribe, selection.snapshot, selection.snapshot);
  const { pathname } = useLocation();
  const cards = useCards(project ?? "");
  const single = useSingleRepo(project ?? undefined);
  const linking = useMemo<CardLinking | null>(() => {
    if (!project) return null;
    const all = cards.data ?? [];
    const found = (ref: string) => {
      const r = resolveCardRef(all, ref);
      return r.ok ? r.card.id : null;
    };
    return {
      project,
      exists: (ref) => found(ref) !== null,
      idOf: (ref) => found(ref) ?? ref,
      show: (id) => displayCardRef(id, single),
      open: (id, opener) => selection.open(id, pathname, opener),
    };
  }, [project, cards.data, pathname, selection, single]);
  // A card does not follow the user to another page, nor come back with them.
  useEffect(() => {
    if (selected && selected.path !== pathname) selection.close();
  }, [selected, pathname, selection]);
  return (
    <CardLinkingContext.Provider value={linking}>
      {children}
      {project && selected?.path === pathname && (
        <LinkedCard
          project={project}
          id={selected.id}
          opener={selected.opener}
          onClose={() => selection.close()}
        />
      )}
    </CardLinkingContext.Provider>
  );
}

/** A card's reference on the board: a link to its issue when it has one, plain text otherwise. */
export function CardRefLink({ reference, url }: { reference: string; url: string | undefined }) {
  if (!url) return <>{reference}</>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="relative text-link underline hover:text-hover transition-colors"
    >
      {reference}
    </a>
  );
}
