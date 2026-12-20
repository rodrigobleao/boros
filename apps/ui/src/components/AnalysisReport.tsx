import type { ReviewState } from "@boros/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import {
  allowed,
  canStart,
  type LastAnalysis,
  lastCostLine,
  proposalLabels,
  reviewChanged,
  stateOf,
  stateText,
} from "../lib/analysis";
import { api } from "../lib/api";
import { LiveContext } from "../lib/hooks";

const ACTION = "text-link underline hover:text-hover transition-colors";

/** The measured cost of the last analysis of a type, read before a new one starts. */
function useLastAnalysis(project: string, type: string) {
  return useQuery({
    queryKey: ["analysis-last", project, type],
    queryFn: () =>
      api<LastAnalysis>(
        "GET",
        `/api/projects/${encodeURIComponent(project)}/analyses/${encodeURIComponent(type)}/last`,
      ),
  });
}

/** The analysis types the heart knows: one file each in brain/analyses. */
function useAnalysisTypes() {
  return useQuery({
    queryKey: ["analysis-types"],
    queryFn: () => api<{ types: string[] }>("GET", "/api/analyses/types"),
  });
}

/**
 * Reads a chat's messages again when the heart says its report changed (accepted): the report
 * travels on a message, and a message already shown is not sent twice. Without a live connection it does nothing.
 */
export function useReviewUpdates(chatId: string | undefined): void {
  const live = useContext(LiveContext);
  const qc = useQueryClient();
  useEffect(() => {
    if (!live || !chatId) return;
    return live.on((msg) => {
      if (reviewChanged(msg, chatId)) void qc.invalidateQueries({ queryKey: ["messages", chatId] });
    });
  }, [live, chatId, qc]);
}

/** Apply or skip proposals of a chat's report; the heart's answer is the report's new state, read again. */
function useReviewAction(chatId: string | undefined, verb: "apply" | "skip", at: string) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (body: { findings: number[]; proposal?: number }) =>
      api("POST", `/api/chats/${encodeURIComponent(chatId ?? "")}/review/${verb}`, { ...body, at }),
    onMutate: () => setError(null),
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
    // A refusal or a failure also changes what the report shows: read it again either way.
    onSettled: () => qc.invalidateQueries({ queryKey: ["messages", chatId] }),
  });
  return { mutation, error };
}

/** An analysis report in the chat: every finding with its evidence and each proposal with its state, Apply and Skip. */
export function AnalysisReport({ review }: { review: ReviewState }) {
  const chatId = review.chat;
  const apply = useReviewAction(chatId, "apply", review.at);
  const skip = useReviewAction(chatId, "skip", review.at);
  const labels = proposalLabels(review.report);
  const busy = apply.mutation.isPending || skip.mutation.isPending;
  return (
    <section className="rounded-xl border border-border bg-surface px-4 py-3 text-sm">
      <h3 className="font-medium">{review.report.type} analysis</h3>
      <p className="mt-1">{review.report.summary}</p>
      <ol className="mt-3 space-y-3">
        {review.report.findings.map((f, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: findings never reorder
          <li key={`${i}-${f.title}`} className="border-t border-border pt-2">
            <p>
              <span className="font-medium">{f.title}</span>{" "}
              <span className="text-muted">({f.severity})</span>
            </p>
            <p>{f.detail}</p>
            <ul className="mt-1 text-muted">
              {f.evidence.map((e) => (
                <li key={`${e.source}-${e.ref}`}>
                  {e.source} {e.ref}: {e.quote}
                </li>
              ))}
            </ul>
            {f.proposals.length > 0 && (
              <ul className="mt-1">
                {f.proposals.map((_, k) => {
                  const status = stateOf(review, i, k);
                  const can = allowed(status.state);
                  const label = labels[i]?.[k] ?? "";
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: proposals never reorder
                    <li key={`${k}-${label}`} className="flex flex-wrap items-center gap-2">
                      <span>Proposal: {label}</span>
                      <span className="text-muted">[{stateText(status)}]</span>
                      {chatId && can.apply && (
                        <button
                          type="button"
                          className={ACTION}
                          disabled={busy}
                          aria-label={`Apply ${label}`}
                          onClick={() => apply.mutation.mutate({ findings: [i], proposal: k })}
                        >
                          {status.state === "failed" ? "Retry" : "Apply"}
                        </button>
                      )}
                      {chatId && can.skip && (
                        <button
                          type="button"
                          className={ACTION}
                          disabled={busy}
                          aria-label={`Skip ${label}`}
                          onClick={() => skip.mutation.mutate({ findings: [i], proposal: k })}
                        >
                          Skip
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        ))}
      </ol>
      {(apply.error ?? skip.error) && <p role="alert">{apply.error ?? skip.error}</p>}
    </section>
  );
}

/** Starts an analysis of the chosen type, with the measured cost of the last one of that type shown first. */
export function StartAnalysis({ project, onNotice }: { project: string; onNotice: (text: string) => void }) {
  const [type, setType] = useState<string>("backlog");
  const [open, setOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  const types = useAnalysisTypes();
  const known = types.data?.types ?? [];
  const chosen = known.includes(type) ? type : (known[0] ?? type);
  const last = useLastAnalysis(project, chosen);
  const start = useMutation({
    mutationFn: () => api("POST", `/api/projects/${encodeURIComponent(project)}/analyses`, { type: chosen }),
    onSuccess: () => setOpen(false),
    onError: (e) => onNotice(e instanceof Error ? e.message : String(e)),
  });
  if (!open)
    return (
      <button
        type="button"
        className={ACTION}
        onClick={() => {
          // The measurement may be older than a run that finished while this panel was closed: read it again.
          void last.refetch();
          setOpenedAt(Date.now());
          setOpen(true);
        }}
      >
        Analyze
      </button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <select
        aria-label="Analysis type"
        value={chosen}
        onChange={(e) => setType(e.target.value)}
        className="rounded-lg border border-border bg-surface px-2 py-1"
      >
        {known.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>
      <p className="text-sm text-muted">
        {last.isError
          ? `The cost of the last ${chosen} analysis could not be read.`
          : lastCostLine(chosen, last.data)}
      </p>
      <button
        type="button"
        disabled={
          !canStart({
            typesLoaded: types.isSuccess,
            costLoaded: last.isSuccess && last.dataUpdatedAt >= openedAt,
            pending: start.isPending,
          })
        }
        className={ACTION}
        onClick={() => start.mutate()}
      >
        Start
      </button>
      <button type="button" className={ACTION} onClick={() => setOpen(false)}>
        Cancel
      </button>
    </div>
  );
}
