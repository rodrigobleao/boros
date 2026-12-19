import { BUILTIN_ANALYSIS_TYPES, type ReviewState } from "@boros/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import {
  applicableFindings,
  findingState,
  findingsBody,
  type LastAnalysis,
  lastCostLine,
  pdfFileName,
  proposalLine,
  reportPdf,
  reviewChanged,
  reviewPath,
} from "../lib/analysis";
import { api } from "../lib/api";
import { LiveContext } from "../lib/hooks";

const ACTION = "text-link underline hover:text-hover transition-colors";

function downloadPdf(review: ReviewState): void {
  const blob = new Blob([reportPdf(review)], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = pdfFileName(review);
  a.click();
  URL.revokeObjectURL(url);
}

/** The measured cost of the last analysis of a type, shown before a new one starts. */
export function AnalysisCostLine({ project, type }: { project: string; type: string }) {
  const last = useQuery({
    queryKey: ["analysis-last", project, type],
    queryFn: () =>
      api<LastAnalysis>(
        "GET",
        `/api/projects/${encodeURIComponent(project)}/analyses/${encodeURIComponent(type)}/last`,
      ),
  });
  return <p className="text-sm text-muted">{lastCostLine(type, last.data)}</p>;
}

/**
 * Reads a chat's messages again when the heart says its report changed (accepted, applied or skipped): the report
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

/** An analysis report in the chat: every finding with its evidence and proposals, each applied or skipped on its own. */
export function AnalysisReport({ chatId, review }: { chatId: string; review: ReviewState }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: ({ verb, findings }: { verb: "apply" | "skip"; findings: number[] }) =>
      api("POST", reviewPath(chatId, verb), findingsBody(findings)),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ["messages", chatId] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  });
  const open = applicableFindings(review);
  return (
    <section className="rounded-xl border border-border bg-surface px-4 py-3 text-sm">
      <h3 className="font-medium">{review.report.type} analysis</h3>
      <p className="mt-1">{review.report.summary}</p>
      <div className="mt-2 flex flex-wrap gap-x-3">
        {open.length > 0 && (
          <button
            type="button"
            disabled={act.isPending}
            className={ACTION}
            onClick={() => act.mutate({ verb: "apply", findings: open })}
          >
            Apply all
          </button>
        )}
        <button type="button" className={ACTION} onClick={() => downloadPdf(review)}>
          Export PDF
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-danger">
          {error}
        </p>
      )}
      <ol className="mt-3 space-y-3">
        {review.report.findings.map((f, i) => {
          const state = findingState(review, i);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: findings are addressed by position and never reorder
            <li key={`${i}-${f.title}`} className="border-t border-border pt-2">
              <p>
                <span className="font-medium">{f.title}</span>{" "}
                <span className="text-muted">({f.severity})</span>
                {state !== "open" && <span className="ml-2 text-muted">{state}</span>}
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
                  {f.proposals.map((p) => (
                    <li key={proposalLine(p)}>Proposal: {proposalLine(p)}</li>
                  ))}
                </ul>
              )}
              {state === "open" && (
                <p className="mt-1 flex gap-x-3">
                  {f.proposals.length > 0 && (
                    <button
                      type="button"
                      disabled={act.isPending}
                      className={ACTION}
                      onClick={() => act.mutate({ verb: "apply", findings: [i] })}
                    >
                      Apply
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={act.isPending}
                    className={ACTION}
                    onClick={() => act.mutate({ verb: "skip", findings: [i] })}
                  >
                    Skip
                  </button>
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Starts an analysis of the chosen type, with the measured cost of the last one of that type shown first. */
export function StartAnalysis({ project, onNotice }: { project: string; onNotice: (text: string) => void }) {
  const [type, setType] = useState<string>("backlog");
  const [open, setOpen] = useState(false);
  const start = useMutation({
    mutationFn: () => api("POST", `/api/projects/${encodeURIComponent(project)}/analyses`, { type }),
    onSuccess: () => setOpen(false),
    onError: (e) => onNotice(e instanceof Error ? e.message : String(e)),
  });
  if (!open)
    return (
      <button type="button" className={ACTION} onClick={() => setOpen(true)}>
        Analyze
      </button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <select
        aria-label="Analysis type"
        value={type}
        onChange={(e) => setType(e.target.value)}
        className="rounded-lg border border-border bg-surface px-2 py-1"
      >
        {BUILTIN_ANALYSIS_TYPES.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>
      <AnalysisCostLine key={type} project={project} type={type} />
      <button type="button" disabled={start.isPending} className={ACTION} onClick={() => start.mutate()}>
        Start
      </button>
      <button type="button" className={ACTION} onClick={() => setOpen(false)}>
        Cancel
      </button>
    </div>
  );
}
