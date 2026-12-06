import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { confirmHeadAction } from "../lib/board-actions";
import { useOptimisticBoard } from "../lib/board-react";
import type { PendingAction } from "../lib/hooks";

interface WriteDetails {
  card: string;
  label: string;
  files: Array<{ path: string; current: string | null }>;
  diff: string;
}

function writeDetails(a: PendingAction): WriteDetails | null {
  if (a.action.action !== "write_request") return null;
  return (a.action as unknown as { request: WriteDetails }).request;
}

/**
 * Something waiting for the user, with Confirm/Approve and Reject. An adoption or a scope widening needs a tap;
 * anything else asks for Face ID / Touch ID when it is approved (the API answers 403 and `api` asks for it, then
 * retries). Other card actions never wait here: they run at once and are audited in the digest (ADR 0026).
 */
export function PendingActionItem({ action: a }: { action: PendingAction }) {
  const qc = useQueryClient();
  const optimistic = useOptimisticBoard();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = writeDetails(a);
  const hooks = write?.files.some((f) => f.path.startsWith(".claude/hooks/")) ?? false;

  async function decide(verb: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      if (verb === "approve") await confirmHeadAction(optimistic, a);
      else await api("POST", `/api/actions/${a.id}/reject`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["state"] });
    }
  }

  return (
    <div className="rounded-xl border border-warning bg-surface px-3 py-2">
      {write ? (
        <>
          <p className="text-sm">
            <span className="font-semibold">{write.card}</span> asks to write {write.files.length} protected
            file(s), {write.label}:
          </p>
          <ul className="my-1 text-sm">
            {write.files.map((f) => (
              <li key={f.path} className="font-mono">
                {f.path} {f.current === null ? "(new)" : "(changed)"}
              </li>
            ))}
          </ul>
          {hooks && (
            <p className="my-1 rounded-lg bg-warning-soft px-2 py-1 text-sm text-warning">
              Hooks run code on your machine when agents work in this project.
            </p>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer text-muted hover:text-hover transition-colors">Diff</summary>
            <pre className="max-h-96 overflow-auto text-xs">{write.diff || "(no textual changes)"}</pre>
          </details>
        </>
      ) : (
        <p className="whitespace-pre-wrap text-sm">
          {a.summary}
          {a.project ? <span className="text-muted"> · {a.project}</span> : null}
        </p>
      )}
      {error && <p className="mt-1 text-sm text-danger">{error}</p>}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("approve")}
          className="rounded-lg bg-warning px-3 py-1 text-sm text-on-warning disabled:opacity-50 hover:bg-accent-hover transition-colors"
        >
          {busy ? "…" : a.confirm === "tap" ? "Confirm" : "Approve (Face ID)"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("reject")}
          className="rounded-lg border border-border px-3 py-1 text-sm disabled:opacity-50 hover:text-hover hover:border-hover transition-colors"
        >
          Reject
        </button>
      </div>
    </div>
  );
}
