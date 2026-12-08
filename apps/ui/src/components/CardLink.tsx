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
import { CardDetailsModal } from "./CardDetails";

export interface CardLinking {
  project: string;
  exists: (id: string) => boolean;
  open: (id: string, opener: Opener | null) => void;
}

const CardLinkingContext = createContext<CardLinking | null>(null);

/** Null outside `CardLinks`, and where no project says whose cards the ids are. */
export const useCardLinking = (): CardLinking | null => useContext(CardLinkingContext);

export function CardAnchor({ linking, id }: { linking: CardLinking; id: string }) {
  return (
    <a
      href={cardHref(linking.project, id)}
      aria-haspopup="dialog"
      className="card-link"
      onClick={(e) => {
        const opener = e.currentTarget;
        followCardLink(e, () => linking.open(id, opener));
      }}
    >
      {id}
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
  const linking = useMemo<CardLinking | null>(() => {
    if (!project) return null;
    const ids = new Set(cards.data?.map((c) => c.id));
    return {
      project,
      exists: (id) => ids.has(id),
      open: (id, opener) => selection.open(id, pathname, opener),
    };
  }, [project, cards.data, pathname, selection]);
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
