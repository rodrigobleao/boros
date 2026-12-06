import type { Digest, DigestItem } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "../lib/api";
import { acknowledgeAll, actOnItem, digestPath, digestSections, mergedLine, ratesLine } from "../lib/digest";

const VERB_LABEL = { accept: "Accept", swap: "Swap", undo: "Undo" } as const;

/**
 * A project's digest (ADR 0026): what boros did and decided without waiting, to audit. Each item is accepted,
 * swapped, undone or only acknowledged; the inbox reaches zero.
 */
export function DigestPanel({ project }: { project: string }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The first load of the panel counts as opening the digest; refreshes do not.
  const opened = useRef<string | null>(null);
  const digest = useQuery({
    queryKey: ["digest", project],
    queryFn: () => {
      const first = opened.current !== project;
      opened.current = project;
      return api<Digest>("GET", digestPath(project, first));
    },
    refetchInterval: 30_000,
  });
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
  const act = (item: DigestItem, verb: "accept" | "swap" | "undo" | "acknowledge") =>
    void run(() => actOnItem(project, item, verb, deps));
  const d = digest.data;
  const merged = d ? mergedLine(d) : null;
  const rates = d ? ratesLine(d.stats) : null;
  return (
    <section className="mt-6 max-w-3xl">
      <div className="mb-2 flex items-center gap-3 px-1">
        <h2 className="font-semibold">Digest</h2>
        {d && d.items.length > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => acknowledgeAll(project, deps))}
            className="text-sm text-link underline hover:text-hover transition-colors"
          >
            Acknowledge all ({d.items.length})
          </button>
        )}
      </div>
      {error && <p className="mb-2 text-danger">{error}</p>}
      {digest.error && (
        <p className="mb-2 text-danger">Could not load the digest: {(digest.error as Error).message}</p>
      )}
      {d && d.items.length === 0 && <p className="px-1 text-sm text-muted">Nothing waits for you.</p>}
      {d &&
        digestSections(d).map((section) => (
          <div key={section.kind} className="mb-3">
            <h3 className="mb-1 px-1 text-sm font-semibold">{section.heading}</h3>
            <ul className="flex flex-col gap-2">
              {section.items.map((item) => (
                <li key={item.id} className="rounded-xl border border-border bg-surface p-3 text-sm">
                  <p>{item.title}</p>
                  {item.detail && <p className="mt-1 whitespace-pre-wrap text-muted">{item.detail}</p>}
                  <div className="mt-2 flex gap-3">
                    {item.verbs.map((verb) => (
                      <button
                        key={verb}
                        type="button"
                        disabled={busy}
                        onClick={() => act(item, verb)}
                        className="text-link underline hover:text-hover transition-colors"
                      >
                        {VERB_LABEL[verb]}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => act(item, "acknowledge")}
                      className="text-link underline hover:text-hover transition-colors"
                    >
                      Acknowledge
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      {d && d.idle.length > 0 && (
        <div className="mb-3 px-1 text-sm">
          <h3 className="font-semibold">Did not run</h3>
          <ul className="list-disc pl-5 text-muted">
            {d.idle.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {merged && <p className="px-1 text-sm text-muted">{merged}</p>}
      {d && d.quota.length > 0 && <p className="px-1 text-sm text-muted">Quota: {d.quota.join("; ")}</p>}
      {rates && <p className="px-1 text-sm text-muted">{rates}</p>}
    </section>
  );
}
