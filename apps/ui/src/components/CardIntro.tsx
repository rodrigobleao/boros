import { type Card, displayCardRef } from "@boros/shared";
import clsx from "clsx";
import { useId, useState } from "react";
import { useBoardView, useOptimisticBoard } from "../lib/board-react";
import { isLongIntro } from "../lib/card-intro";
import { useCards } from "../lib/hooks";
import { useSingleRepo } from "../lib/project";
import { Markdown } from "./chat/Markdown";

export function CardIntroBlock({
  card,
  expanded,
  onToggle,
  singleRepo = false,
}: {
  card: Card;
  expanded: boolean;
  onToggle: () => void;
  /** The project has one repository: the card reads `#12` rather than `repo#12` (boros#265). */
  singleRepo?: boolean;
}) {
  const shown = displayCardRef(card.id, singleRepo);
  const bodyId = useId();
  const long = isLongIntro(card);
  return (
    <section aria-label={`Card ${shown}`} className="rounded-xl border border-border bg-surface px-4 py-3">
      <h2 className="font-semibold break-words">
        {shown} · {card.title}
      </h2>
      <p className="text-sm text-muted">
        {card.type} · {card.risk} risk
      </p>
      <div id={bodyId} className={clsx("mt-2", long && !expanded && "card-intro-clamped")}>
        {card.description ? (
          <Markdown text={card.description} />
        ) : (
          <p className="text-muted">No description.</p>
        )}
        <h3 className="mt-3 mb-1 font-semibold">Acceptance criteria</h3>
        {card.acceptance.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {card.acceptance.map((criterion, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: plain lines, never reordered; they may repeat
              <li key={i} className="flex gap-2">
                <span aria-hidden="true">☐</span>
                <span className="min-w-0 break-words">{criterion}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">Not defined yet.</p>
        )}
      </div>
      {long && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={onToggle}
          className="mt-1 min-h-8 text-sm text-link underline hover:text-hover transition-colors sm:hidden"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </section>
  );
}

/**
 * The card a chat is about, shown before its first message. Drawn from the board, never stored in the transcript, so
 * it follows every edit of the card.
 */
export function CardIntro({ project, cardId }: { project: string; cardId: string }) {
  const cards = useCards(project);
  const optimistic = useOptimisticBoard();
  const view = useBoardView(optimistic.board, project, cards.data);
  const [expanded, setExpanded] = useState(false);
  const single = useSingleRepo(project);
  const card = view.cards.find((c) => c.id === cardId);
  if (!card) return null;
  return (
    <CardIntroBlock
      card={card}
      expanded={expanded}
      onToggle={() => setExpanded((e) => !e)}
      singleRepo={single}
    />
  );
}
