import type { Decision, DigestItem } from "@boros/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import {
  acceptDecision,
  DECISIONS_SECTION,
  type DecisionDeps,
  type DecisionEntry,
  type DecisionRow,
  decisionCards,
  decisionGroups,
  decisionsApiPath,
  swapDecision,
} from "../lib/decisions";
import { CardText } from "./CardLink";

const STATE_TEXT = {
  provisional: "text-status-attention",
  accepted: "text-status-done",
  swapped: "text-muted",
} as const;

const BUTTON =
  "rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors";

interface Actions {
  busy: boolean;
  /** Act on the digest item that waits for the decision's audit; it leaves the digest. */
  onItem: (item: DigestItem, verb: "accept" | "swap" | "acknowledge") => void;
  /** Act on the decision's record, for one with no such item. */
  onRecord: (action: (deps: DecisionDeps) => Promise<unknown>) => void;
}

function Record({ row }: { row: DecisionRow }) {
  const d = row.decision;
  return (
    <>
      <p className="text-muted">
        {d.id} · <CardText text={d.card} /> · <span className={STATE_TEXT[row.state]}>{row.state}</span> ·
        confidence {d.confidence} · {d.door} door
        {d.supersedes && ` · swaps ${d.supersedes}`}
        {d.supersededBy && ` · swapped for ${d.supersededBy}`}
        {d.swapCard && (
          <>
            {" · "}
            <CardText text={d.swapCard} />
          </>
        )}
      </p>
      <p className="mt-1 break-words">
        <CardText text={d.question} />
      </p>
      <p className="mt-1 break-words font-semibold">{d.choice}</p>
      {d.rationale && (
        <p className="mt-1 break-words text-muted">
          <CardText text={d.rationale} />
        </p>
      )}
      {d.sources.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-muted">
          {d.sources.map((s) => (
            <li key={s} className="break-all">
              {/^https?:\/\//.test(s) ? (
                <a href={s} target="_blank" rel="noreferrer" className="underline hover:text-hover">
                  {s}
                </a>
              ) : (
                s
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Entry({ entry, busy, onItem, onRecord }: { entry: DecisionEntry } & Actions) {
  const { row, item } = entry;
  const canAccept = row ? row.canAccept : item.verbs.includes("accept");
  const canSwap = row ? row.canSwap : item.verbs.includes("swap");
  const act = (verb: "accept" | "swap") => {
    if (item?.verbs.includes(verb)) return onItem(item, verb);
    if (!row) return;
    onRecord((deps) =>
      verb === "accept" ? acceptDecision(row.decision.id, deps) : swapDecision(row.decision, deps),
    );
  };
  return (
    <li className="rounded-xl border border-border bg-surface p-3 text-sm">
      {row ? (
        <Record row={row} />
      ) : (
        <>
          <p className="break-words">
            <CardText text={item.title} />
          </p>
          <p className="mt-1 whitespace-pre-wrap break-words text-muted">
            <CardText text={item.detail} />
          </p>
        </>
      )}
      {(canAccept || canSwap || item) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {canAccept && (
            <button type="button" disabled={busy} onClick={() => act("accept")} className={BUTTON}>
              Accept
            </button>
          )}
          {canSwap && (
            <button type="button" disabled={busy} onClick={() => act("swap")} className={BUTTON}>
              Swap
            </button>
          )}
          {item && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onItem(item, "acknowledge")}
              className={BUTTON}
            >
              Acknowledge
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Entries({ entries, ...actions }: { entries: DecisionEntry[] } & Actions) {
  return (
    <ul className="flex flex-col gap-2">
      {entries.map((entry) => (
        <Entry key={entry.id} entry={entry} {...actions} />
      ))}
    </ul>
  );
}

/**
 * The Digest's Decisions section (ADR 0025): the project's whole decision ledger, important decisions first and the
 * others collapsed, with accept and swap.
 */
export function DecisionList({
  project,
  items,
  ...actions
}: { project: string; items: DigestItem[] } & Actions) {
  const [card, setCard] = useState("");
  const list = useQuery({
    queryKey: ["decisions", project],
    queryFn: () => api<Decision[]>("GET", decisionsApiPath(project)),
    refetchInterval: 30_000,
  });
  const decisions = list.data ?? [];
  const { important, other } = decisionGroups(decisions, items, card || undefined);
  const toAudit = other.filter((e) => e.item).length;
  return (
    <section id={DECISIONS_SECTION} className="mb-3">
      <div className="mb-2 flex items-center gap-3 px-1">
        <h2 className="font-semibold">Decisions</h2>
        <select
          aria-label="Card"
          value={card}
          onChange={(e) => setCard(e.target.value)}
          className="rounded-lg border border-border bg-surface px-2 py-1 text-sm"
        >
          <option value="">All cards</option>
          {decisionCards(decisions).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      {list.error && (
        <p role="alert" className="mb-2 text-danger">
          Could not load decisions: {list.error.message}
        </p>
      )}
      {important.length + other.length === 0 && !list.isPending && (
        <p className="px-1 text-sm text-muted">No decisions yet.</p>
      )}
      <Entries entries={important} {...actions} />
      {other.length > 0 && (
        <details open={important.length === 0} className="mt-2">
          <summary className="cursor-pointer px-1 text-sm font-semibold hover:text-hover transition-colors">
            Other decisions ({other.length}
            {toAudit > 0 && `, ${toAudit} to audit`})
          </summary>
          <div className="mt-2">
            <Entries entries={other} {...actions} />
          </div>
        </details>
      )}
    </section>
  );
}
