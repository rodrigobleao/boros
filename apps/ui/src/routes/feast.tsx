import { type FeastState, rebalanceShares } from "@boros/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { hoursLabel, useFeast, useHeart } from "../lib/hooks";
import { usageText } from "../lib/usage";

/** A mixer channel: the slider is the target share, the fill behind it is what the project actually used. */
function Channel(props: {
  name: string;
  share: number;
  actual: number;
  state: string;
  running: string[];
  cost: number;
  onChange: (v: number) => void;
  onCommit: () => void;
  onResume: () => void;
}) {
  return (
    <div className="flex w-28 shrink-0 flex-col items-center gap-3">
      <span className="text-2xl font-semibold tabular-nums">{Math.round(props.share)}%</span>
      <div className="relative h-64 w-16 rounded-2xl bg-background py-3">
        <div
          className="absolute inset-x-0 bottom-0 rounded-2xl bg-accent-soft"
          style={{ height: `${Math.min(100, props.actual)}%` }}
          aria-hidden
        />
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(props.share)}
          onChange={(e) => props.onChange(Number(e.target.value))}
          onPointerUp={props.onCommit}
          onKeyUp={props.onCommit}
          aria-label={`${props.name} share`}
          className="fader"
        />
      </div>
      <span className="max-w-full truncate font-semibold">{props.name}</span>
      <span
        className={clsx(
          "text-sm",
          props.state === "eating"
            ? "text-status-running"
            : props.state === "paused"
              ? "text-warning"
              : "text-muted",
        )}
      >
        {props.state === "eating" ? `eating ${props.running.join(", ")}` : props.state}
      </span>
      <span className="text-xs text-muted">
        used {Math.round(props.actual)}% · ${props.cost.toFixed(2)}
      </span>
      <button
        type="button"
        onClick={props.onResume}
        title="End every quota pause of this project now: paused cards and a paused eat resume"
        className="cursor-pointer rounded-lg border border-border px-2 py-1 text-xs text-muted hover:text-hover transition-colors"
      >
        Resume
      </button>
    </div>
  );
}

export function FeastPage() {
  const feast = useFeast();
  const heart = useHeart();
  const qc = useQueryClient();
  const [shares, setShares] = useState<Record<string, number>>({});
  const [resumed, setResumed] = useState<string | null>(null);
  const data = feast.data;

  useEffect(() => {
    if (!data) return;
    const s: Record<string, number> = {};
    for (const p of data.projects) s[p.project] = p.share;
    const total = Object.values(s).reduce((a, b) => a + b, 0);
    if (total === 0 && data.projects.length > 0)
      for (const p of data.projects) s[p.project] = 100 / data.projects.length;
    setShares(s);
  }, [data]);

  async function commit() {
    const rounded = Object.fromEntries(Object.entries(shares).map(([k, v]) => [k, Math.round(v)]));
    const next = await api<FeastState>("POST", "/api/feast/shares", rounded);
    qc.setQueryData(["feast"], next);
  }

  /** End every quota pause of a project (the quota came back early): paused cards and a paused eat resume. */
  async function resume(project: string) {
    try {
      const r = await api<{ reply: string; feast: FeastState }>("POST", "/api/feast/resume", { project });
      qc.setQueryData(["feast"], r.feast);
      setResumed(r.reply);
    } catch (e) {
      setResumed(`Could not resume ${project}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function toggleToday(on: boolean) {
    qc.setQueryData(["feast"], await api<FeastState>("POST", "/api/feast/today", { on }));
  }

  async function toggleAlways(on: boolean) {
    await api("PUT", "/api/settings", { alwaysFeasting: { enabled: on } });
    await feast.refetch();
  }

  const main = heart.data?.usage.find((u) => u.runtime === heart.data?.feastRuntime);
  return (
    <div className="mx-auto max-w-5xl p-4">
      <div className="mb-6 flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <h1 className="text-2xl font-semibold">Feast</h1>
        <Link to="/usage" className="text-link underline hover:text-hover">
          Usage
        </Link>
        <p className="text-muted">
          {data ? `${data.agentsRunning} of ${data.agentsAllowed} agents running` : "Loading…"}
          {data?.limitedBy && ` · limited by ${data.limitedBy}`}
        </p>
        <p className="text-muted">
          {hoursLabel(main?.session.minutes ?? null)} window ({main?.runtime ?? "no runtime yet"}):{" "}
          {usageText(main?.session)}
        </p>
      </div>

      {data && data.projects.length === 0 && <p className="text-muted">No projects yet.</p>}
      <div className="flex gap-6 overflow-x-auto rounded-3xl bg-surface p-6">
        {data?.projects.map((p) => (
          <Channel
            key={p.project}
            name={p.project}
            share={shares[p.project] ?? 0}
            actual={p.actualShare}
            state={p.state}
            running={p.running}
            cost={p.costUsd}
            onChange={(v) => setShares((s) => rebalanceShares(s, p.project, v))}
            onCommit={() => void commit()}
            onResume={() => void resume(p.project)}
          />
        ))}
      </div>
      {resumed && (
        <p className="mt-2 text-sm" role="status">
          {resumed}
        </p>
      )}
      <p className="mt-2 text-sm text-muted">
        The slider sets each project's share of the cost in this window; the shaded column is what it has
        actually used.
      </p>

      <section className="mt-8 rounded-3xl bg-surface p-6">
        <div className="flex flex-wrap items-center gap-4">
          <h2 className="text-lg font-semibold">Always Feasting</h2>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={data?.alwaysFeasting.enabled ?? false}
              onChange={(e) => void toggleAlways(e.target.checked)}
              className="h-5 w-5 accent-accent"
            />
            Use leftover quota before each reset
          </label>
        </div>
        <p className="mt-2 text-muted">{data?.alwaysFeasting.reason}</p>
        {data?.alwaysFeasting.nextStartAt && (
          <p className="text-muted">
            Planned start: {new Date(data.alwaysFeasting.nextStartAt).toLocaleTimeString()}
          </p>
        )}
        <label className="mt-4 flex items-center gap-2 border-t border-border pt-4">
          <input
            type="checkbox"
            checked={data?.alwaysFeasting.todayWeAreFeasting ?? false}
            onChange={(e) => void toggleToday(e.target.checked)}
            className="h-5 w-5 accent-accent"
          />
          <span>
            <strong>Today we are feasting</strong>{" "}
            <span className="text-muted">
              — start even while you are active (the weekly reserve still applies)
            </span>
          </span>
        </label>
      </section>
    </div>
  );
}
