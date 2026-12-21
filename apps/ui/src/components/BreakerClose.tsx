import type { BreakerView } from "@boros/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { closeBreaker, fetchBreaker } from "../lib/api";

const ACTION = "text-link underline hover:text-hover transition-colors";

/** What an open or half-open breaker's line says; null while it is closed. */
export function breakerText(b: BreakerView): string | null {
  if (b.state === "closed") return null;
  if (b.state === "open")
    return `Circuit breaker open until ${b.halfOpenAt ?? "it is closed"}: ${b.cause ?? "no cause recorded"}`;
  return b.trial
    ? `Circuit breaker half-open: ${b.trial} is its one try`
    : "Circuit breaker half-open: the next card to start is its one try";
}

/** An open or half-open breaker's line with its Close action; nothing while the breaker is closed. */
export function BreakerLine({
  breaker,
  busy,
  error,
  onClose,
}: {
  breaker: BreakerView;
  busy: boolean;
  error: string | null;
  onClose: () => void;
}): ReactElement | null {
  const text = breakerText(breaker);
  if (text === null) return null;
  return (
    <div className="rounded-xl border border-border bg-surface px-4 py-3 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className={breaker.state === "open" ? "text-danger" : "text-warning"}>{text}</span>
        <button type="button" disabled={busy} onClick={onClose} className={ACTION}>
          Close
        </button>
      </p>
      {error && (
        <p role="alert" className="mt-1 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A project's circuit breaker, shown while open or half-open, with a Close action (card 1428): the same close as
 * `boros breaker close <project>`, recorded in the digest; the line updates from the heart's answer.
 */
export function BreakerClose({ project }: { project: string }): ReactElement | null {
  const qc = useQueryClient();
  const breaker = useQuery({
    queryKey: ["breaker", project],
    queryFn: () => fetchBreaker(project),
    refetchInterval: 60_000,
  });
  // The project travels with the request: a close still pending when the page moves to another project updates the
  // breaker it closed, never the one shown now. A read of that breaker still on its way was answered before the close:
  // it is cancelled first, so its older answer never brings the line back.
  const close = useMutation({
    mutationFn: (target: string) => closeBreaker(target),
    onSuccess: async (view: BreakerView, target: string) => {
      await qc.cancelQueries({ queryKey: ["breaker", target] });
      qc.setQueryData(["breaker", target], view);
    },
  });
  if (!breaker.data) return null;
  return (
    <BreakerLine
      breaker={breaker.data}
      busy={close.isPending}
      error={close.error ? close.error.message : null}
      onClose={() => close.mutate(project)}
    />
  );
}
