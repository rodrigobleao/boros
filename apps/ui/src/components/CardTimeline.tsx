import { useEffect, useState } from "react";
import { api } from "../lib/api";
import {
  groupRows,
  hasOpenPhase,
  layoutSegments,
  loadTimeline,
  reloadsTimeline,
  type TimelineLoad,
  timeText,
  totalsView,
} from "../lib/card-timeline";
import { useLive } from "../lib/hooks";

const request = (method: string, path: string) => api<unknown>(method, path);

/** The Timeline tab: one bar of the card's phases, the totals and the phases by attempt. */
export function CardTimeline({ project, id }: { project: string; id: string }) {
  const live = useLive();
  const [load, setLoad] = useState<TimelineLoad>({ state: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const [tries, setTries] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tries` restarts the load
  useEffect(() => {
    let current = true;
    const fetchIt = () =>
      void loadTimeline(request, project, id).then((l) => {
        if (current) setLoad(l);
      });
    fetchIt();
    const off = live.on((msg) => {
      if (reloadsTimeline(msg, project, id)) fetchIt();
    });
    return () => {
      current = false;
      off();
    };
  }, [live, project, id, tries]);
  const open = load.state === "loaded" && hasOpenPhase(load.timeline);
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open]);
  if (load.state === "loading")
    return (
      <p role="status" className="text-muted">
        Loading…
      </p>
    );
  if (load.state === "failed")
    return (
      <p role="alert" className="text-danger">
        Could not load the timeline: {load.error}{" "}
        <button
          type="button"
          onClick={() => {
            setLoad({ state: "loading" });
            setTries(tries + 1);
          }}
          className="text-link underline hover:text-hover"
        >
          Try again
        </button>
      </p>
    );
  const { timeline, loadedAt } = load;
  const segments = layoutSegments(timeline, now);
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
        {totalsView(timeline, loadedAt, now).map((t) => (
          <div key={t.label} className="contents">
            <dt className="text-muted">{t.label}</dt>
            <dd>{t.value}</dd>
          </div>
        ))}
      </dl>
      <div
        role="img"
        aria-label="Phases of the card, sized by duration"
        className="flex h-4 w-full overflow-hidden rounded"
      >
        {segments.map((s) => (
          <div
            key={s.key}
            title={`${s.phase.status.replace("_", " ")}: ${timeText(s.durationMs)}`}
            style={{ width: `${s.widthPct}%` }}
            className={`${s.className} min-w-px`}
          />
        ))}
      </div>
      {groupRows(timeline, now).map((g) => (
        <section key={g.attempt}>
          <h3 className="mb-1 font-semibold">Attempt {g.attempt}</h3>
          <ul className="flex flex-col gap-2">
            {g.rows.map((r) => (
              <li key={r.key} className="rounded-lg border border-border p-2">
                <p>
                  <span className="font-semibold">{r.label}</span> · {r.duration}
                  {r.approximate && <span className="text-muted"> · approximate</span>}
                </p>
                <p className="text-muted">{r.ai}</p>
                <p className="text-muted">
                  {r.tokens} · cost {r.cost}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
