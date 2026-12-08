import type { Decision, Digest, DigestItem } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { decisionsPath } from "../lib/decisions";
import {
  acknowledgeAll,
  actOnItem,
  auditCount,
  type DigestSection,
  digestPageSections,
  digestPath,
  digestSections,
  markDigestOpened,
  mergedLine,
  ratesLine,
  showDigestOnHome,
} from "../lib/digest";
import { CardLinks, CardText } from "./CardLink";
import { Modal } from "./Modal";

const VERB_LABEL = { accept: "Accept", swap: "Swap", undo: "Undo" } as const;
const ACTION = "text-link underline hover:text-hover transition-colors";

/** A project's digest (ADR 0026), shared by the sidebar's count, the home's modal and the digest page. */
function useDigest(project: string) {
  return useQuery({
    queryKey: ["digest", project],
    queryFn: () => api<Digest>("GET", digestPath(project)),
    refetchInterval: 60_000,
  });
}

function useMarkOpened(project: string): () => Promise<void> {
  const qc = useQueryClient();
  return useCallback(
    () =>
      markDigestOpened(project, {
        request: (method, path) => api<Digest>(method, path),
        update: (change) => qc.setQueryData<Digest>(["digest", project], change),
      }),
    [project, qc],
  );
}

function useDigestActions(project: string) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deps = {
    confirm: (q: string) => window.confirm(q),
    prompt: (q: string) => window.prompt(q),
    request: (method: string, path: string, body?: unknown) => api(method, path, body),
  };
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["digest", project] });
      await qc.invalidateQueries({ queryKey: ["decisions", project] });
    }
  };
  return {
    busy,
    error,
    act: (item: DigestItem, verb: "accept" | "swap" | "undo" | "acknowledge") =>
      void run(() => actOnItem(project, item, verb, deps)),
    acknowledgeAll: () => void run(() => acknowledgeAll(project, deps)),
  };
}

type Actions = ReturnType<typeof useDigestActions>;

function Items({ items, actions }: { items: DigestItem[]; actions: Actions }) {
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item) => (
        <li key={item.id} className="rounded-xl border border-border bg-surface p-3 text-sm">
          <p className="break-words">
            <CardText text={item.title} />
          </p>
          {item.detail && (
            <p className="mt-1 whitespace-pre-wrap break-words text-muted">
              <CardText text={item.detail} />
            </p>
          )}
          <div className="mt-2 flex gap-3">
            {item.verbs.map((verb) => (
              <button
                key={verb}
                type="button"
                disabled={actions.busy}
                onClick={() => actions.act(item, verb)}
                className={ACTION}
              >
                {VERB_LABEL[verb]}
              </button>
            ))}
            <button
              type="button"
              disabled={actions.busy}
              onClick={() => actions.act(item, "acknowledge")}
              className={ACTION}
            >
              Acknowledge
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Sections({ sections, actions }: { sections: DigestSection[]; actions: Actions }) {
  return sections.map((section) => (
    <section key={section.kind} className="mb-3">
      <h3 className="mb-1 px-1 text-sm font-semibold">{section.heading}</h3>
      <Items items={section.items} actions={actions} />
    </section>
  ));
}

/** The sidebar's Digest entry, with how many items still wait for an audit. */
export function DigestNavLink({ project, className }: { project: string; className: string }) {
  const count = auditCount(useDigest(project).data);
  return (
    <Link to="/p/$project/digest" params={{ project }} className={className}>
      Digest
      {count > 0 && (
        <span className="ml-2 rounded-full bg-accent px-1.5 text-xs text-on-accent">
          {count}
          <span className="sr-only"> to audit</span>
        </span>
      )}
    </Link>
  );
}

/** The current project's unopened digest, over its chat. Closing it leaves every item to audit. */
export function HomeDigest({ project }: { project: string }) {
  const digest = useDigest(project);
  const markOpened = useMarkOpened(project);
  const actions = useDigestActions(project);
  // Decided once, on the first fresh answer: a digest sent while the user types does not cover the chat.
  const [modal, setModal] = useState<"undecided" | "open" | "closed">("undecided");
  const [openError, setOpenError] = useState<string | null>(null);
  const fresh = digest.isFetchedAfterMount && !digest.isError ? digest.data : undefined;
  useEffect(() => {
    if (modal !== "undecided" || !fresh) return;
    if (!showDigestOnHome(project, fresh)) return setModal("closed");
    setModal("open");
    markOpened().catch((e: unknown) => setOpenError(e instanceof Error ? e.message : String(e)));
  }, [modal, fresh, project, markOpened]);
  const d = digest.data;
  if (modal !== "open" || !d) return null;
  const merged = mergedLine(d);
  const error = actions.error ?? openError;
  return (
    <CardLinks project={project}>
      <Modal title={`${project}: your digest`} onClose={() => setModal("closed")}>
        {error && (
          <p role="alert" className="mb-2 text-danger">
            {error}
          </p>
        )}
        {d.items.length === 0 && <p className="text-muted">Nothing waits for you.</p>}
        <Sections sections={digestSections(d)} actions={actions} />
        {merged && (
          <p className="px-1 text-muted">
            <CardText text={merged} />
          </p>
        )}
        <p className="mt-3 px-1">
          <Link to="/p/$project/digest" params={{ project }} className={ACTION}>
            Open the full digest
          </Link>
        </p>
      </Modal>
    </CardLinks>
  );
}

/** The digest as its own page: what matters first, the routine collapsed. */
export function DigestBody({ project }: { project: string }) {
  const digest = useDigest(project);
  const decisions = useQuery({
    queryKey: ["decisions", project],
    queryFn: () => api<Decision[]>("GET", decisionsPath(project)),
  });
  const markOpened = useMarkOpened(project);
  const actions = useDigestActions(project);
  const [openError, setOpenError] = useState<string | null>(null);
  useEffect(() => {
    markOpened().catch((e: unknown) => setOpenError(e instanceof Error ? e.message : String(e)));
  }, [markOpened]);
  const d = digest.data;
  const page = d ? digestPageSections(d, decisions.data ?? []) : null;
  const merged = d ? mergedLine(d) : null;
  const rates = d ? ratesLine(d.stats) : null;
  const error = actions.error ?? openError;
  return (
    <CardLinks project={project}>
      <div className="mx-auto max-w-3xl p-4">
        <div className="mb-3 flex items-center gap-3">
          <h1 className="text-xl font-semibold">Digest</h1>
          {d && d.items.length > 0 && (
            <button type="button" disabled={actions.busy} onClick={actions.acknowledgeAll} className={ACTION}>
              Acknowledge all ({d.items.length})
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="mb-2 text-danger">
            {error}
          </p>
        )}
        {digest.error && (
          <p role="alert" className="mb-2 text-danger">
            Could not load the digest: {digest.error.message}
          </p>
        )}
        {digest.isPending && <p className="text-muted">Loading…</p>}
        {d && d.items.length === 0 && <p className="mb-3 text-muted">Nothing waits for you.</p>}
        {page && page.pinned.length > 0 && (
          <section className="mb-3">
            <h2 className="mb-1 px-1 text-sm font-semibold">Important decisions</h2>
            <Items items={page.pinned} actions={actions} />
          </section>
        )}
        {page && <Sections sections={page.exceptions} actions={actions} />}
        {d && page && (
          <details className="rounded-xl border border-border p-3 text-sm">
            <summary className="cursor-pointer font-semibold hover:text-hover transition-colors">
              Routine ({page.routineCount})
            </summary>
            <div className="mt-3">
              <Sections sections={page.routine} actions={actions} />
              {d.idle.length > 0 && (
                <div className="mb-3 px-1">
                  <h3 className="font-semibold">Did not run</h3>
                  <ul className="list-disc pl-5 text-muted">
                    {d.idle.map((line) => (
                      <li key={line}>
                        <CardText text={line} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {merged && (
                <p className="px-1 text-muted">
                  <CardText text={merged} />
                </p>
              )}
              {d.quota.length > 0 && <p className="px-1 text-muted">Quota: {d.quota.join("; ")}</p>}
              {rates && <p className="px-1 text-muted">{rates}</p>}
            </div>
          </details>
        )}
      </div>
    </CardLinks>
  );
}
