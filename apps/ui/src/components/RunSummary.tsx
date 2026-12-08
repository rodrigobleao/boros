import type { DigestItem, RunSummary, UnseenRun } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { decisionsPath } from "../lib/decisions";
import { actOnItem } from "../lib/digest";
import { useLive } from "../lib/hooks";
import {
  closeRun,
  isRunEnd,
  markRunSeen,
  pendingRun,
  type RunRef,
  type RunRow,
  runSummaryPath,
  runSummarySections,
  runTitle,
  tokensLine,
  UNSEEN_RUNS_PATH,
  withoutItem,
} from "../lib/run-summary";
import { CardLinks, CardText } from "./CardLink";
import { Modal } from "./Modal";

const ACTION = "text-link underline hover:text-hover transition-colors";
const VERB_LABEL = { accept: "Accept", swap: "Swap", undo: "Undo" } as const;
const UNSEEN_KEY = ["runs", "unseen"] as const;

function useRunActions(project: string, id: number) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (item: DigestItem, verb: "accept" | "swap" | "undo" | "acknowledge") => {
    setBusy(true);
    setError(null);
    try {
      // The digest's own action: it acknowledges the item there too.
      const done = await actOnItem(project, item, verb, {
        confirm: (q) => window.confirm(q),
        prompt: (q) => window.prompt(q),
        request: (method, path, body) => api(method, path, body),
      });
      if (done) qc.setQueryData<RunSummary>(["run", project, id], (s) => s && withoutItem(s, item.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["digest", project] });
      await qc.invalidateQueries({ queryKey: ["decisions", project] });
    }
  };
  return { busy, error, act };
}

function Row({
  project,
  row,
  actions,
}: {
  project: string;
  row: RunRow;
  actions: ReturnType<typeof useRunActions>;
}) {
  const { item } = row;
  return (
    <li className="rounded-xl border border-border bg-surface p-3 text-sm">
      <p className="break-words">
        <CardText text={row.text} />
      </p>
      {row.detail && (
        <p className="mt-1 whitespace-pre-wrap break-words text-muted">
          <CardText text={row.detail} />
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-3">
        {row.card && /^[A-Z][A-Z0-9]*-\d+$/.test(row.card) && (
          <Link to="/p/$project/board" params={{ project }} search={{ card: row.card }} className={ACTION}>
            Open {row.card}
          </Link>
        )}
        {item?.verbs.map((verb) => (
          <button
            key={verb}
            type="button"
            disabled={actions.busy}
            onClick={() => void actions.act(item, verb)}
            className={ACTION}
          >
            {VERB_LABEL[verb]}
          </button>
        ))}
        {item && (
          <button
            type="button"
            disabled={actions.busy}
            onClick={() => void actions.act(item, "acknowledge")}
            className={ACTION}
          >
            Acknowledge
          </button>
        )}
      </div>
    </li>
  );
}

/** What an eat or a lick all did, as a modal. Opening it marks it seen; acting on an entry acts in the digest. */
export function RunSummaryModal({
  project,
  id,
  onClose,
}: {
  project: string;
  id: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const summary = useQuery({
    queryKey: ["run", project, id],
    queryFn: () => api<RunSummary>("GET", runSummaryPath(project, id)),
  });
  const actions = useRunActions(project, id);
  const [seenError, setSeenError] = useState<string | null>(null);
  const s = summary.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per summary, when it first loads
  useEffect(() => {
    if (!s) return;
    markRunSeen(s, {
      request: (method, path) => api(method, path),
      update: (change) => qc.setQueryData<RunSummary>(["run", project, id], change),
    })
      .then(() => qc.invalidateQueries({ queryKey: UNSEEN_KEY }))
      .catch((e: unknown) => setSeenError(e instanceof Error ? e.message : String(e)));
  }, [s?.id]);
  const error = actions.error ?? seenError;
  return (
    <CardLinks project={project}>
      <Modal title={s ? runTitle(s) : "Run summary"} onClose={onClose}>
        {summary.isPending && <p role="status">Loading…</p>}
        {summary.error && (
          <p role="alert" className="text-danger">
            Could not load this summary: {summary.error.message}
          </p>
        )}
        {error && (
          <p role="alert" className="mb-2 text-danger">
            {error}
          </p>
        )}
        {s && (
          <>
            <p className="mb-3 px-1 text-muted">
              <time dateTime={s.startedAt}>{new Date(s.startedAt).toLocaleString()}</time>
              {" – "}
              <time dateTime={s.endedAt}>{new Date(s.endedAt).toLocaleString()}</time>
            </p>
            {runSummarySections(s).map((section) => (
              <section key={section.key} className="mb-3">
                <h3 className="mb-1 px-1 text-sm font-semibold">{section.heading}</h3>
                <ul className="flex flex-col gap-2">
                  {section.rows.map((row) => (
                    <Row key={row.key} project={project} row={row} actions={actions} />
                  ))}
                </ul>
              </section>
            ))}
            {s.kind === "eat" && (
              <>
                <p className="mb-3 px-1 text-muted">Used: {tokensLine(s.tokens)}</p>
                <section className="mb-3">
                  <h3 className="mb-1 px-1 text-sm font-semibold">What is next</h3>
                  <ul className="list-disc pl-6 text-sm">
                    {s.next.map((line) => (
                      <li key={line}>
                        <CardText text={line} />
                      </li>
                    ))}
                  </ul>
                </section>
              </>
            )}
            <p className="mt-3 px-1">
              <Link {...decisionsPath(project)} className={ACTION}>
                Open the digest
              </Link>
            </p>
          </>
        )}
      </Modal>
    </CardLinks>
  );
}

/**
 * The oldest summary the user has not seen, over whatever page is open: on the next visit, or at once when a run
 * ends while the app is open.
 */
export function PendingRunSummary() {
  const qc = useQueryClient();
  const live = useLive();
  const { pathname } = useLocation();
  const unseen = useQuery({
    queryKey: UNSEEN_KEY,
    queryFn: () => api<UnseenRun[]>("GET", UNSEEN_RUNS_PATH),
    refetchInterval: 5 * 60_000,
  });
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  useEffect(
    () =>
      live.on((msg) => {
        if (isRunEnd(msg)) void qc.invalidateQueries({ queryKey: UNSEEN_KEY });
      }),
    [live, qc],
  );
  // Kept once shown: opening it marks it seen, and it must not vanish from the unseen list while it is read.
  const [shown, setShown] = useState<RunRef | null>(null);
  const next = pendingRun(unseen.data ?? [], closed, pathname);
  useEffect(() => {
    if (!shown && next) setShown(next);
  }, [shown, next]);
  if (!shown) return null;
  return (
    <RunSummaryModal
      key={`${shown.project}/${shown.id}`}
      project={shown.project}
      id={shown.id}
      onClose={() => {
        setClosed((c) => closeRun(c, shown));
        setShown(null);
      }}
    />
  );
}
