import { USAGE_RANGES, type UsageCostGroup, type UsageMetrics, type UsageRange } from "@boros/shared";
import clsx from "clsx";
import { useState } from "react";
import { useUsageMetrics } from "../lib/hooks";
import {
  cardTimeRows,
  costText,
  durationText,
  parseRange,
  pctText,
  phaseMedianRows,
  RANGE_LABEL,
  ratioText,
  whenText,
} from "../lib/usage";

const RANGE_KEY = "boros.usage.range";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 rounded-3xl bg-surface p-6">
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-sm text-muted">{label}</span>
      <span className="text-xl font-semibold tabular-nums">{value}</span>
    </div>
  );
}

function Groups({ title, groups }: { title: string; groups: UsageCostGroup[] }) {
  return (
    <div>
      <h3 className="mb-1 font-semibold">{title}</h3>
      {groups.length === 0 ? (
        <p className="text-muted">No merged card in this period.</p>
      ) : (
        <table className="w-full text-left tabular-nums">
          <thead className="text-sm text-muted">
            <tr>
              <th className="font-normal">Name</th>
              <th className="font-normal">Cards</th>
              <th className="font-normal">Per card</th>
              <th className="font-normal">Total</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.key}>
                <td>{g.key || "none"}</td>
                <td>{g.cards}</td>
                <td>{costText(g.perCardUsd)}</td>
                <td>{costText(g.totalUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Metrics({ m }: { m: UsageMetrics }) {
  return (
    <>
      <Section title="Quota">
        <table className="w-full text-left tabular-nums">
          <thead className="text-sm text-muted">
            <tr>
              <th className="font-normal">Runtime</th>
              <th className="font-normal">Window</th>
              <th className="font-normal">Used</th>
              <th className="font-normal">Resets</th>
              <th className="font-normal">Runs out</th>
              <th className="font-normal">Confidence</th>
            </tr>
          </thead>
          <tbody>
            {m.quota.map((q) => (
              <tr key={`${q.runtime}/${q.window}`}>
                <td>{q.runtime}</td>
                <td>{q.window}</td>
                <td>{pctText(q.usedPct)}</td>
                <td>{whenText(q.resetsAt)}</td>
                <td>{whenText(q.exhaustsAt)}</td>
                <td>{q.confidence ?? "unknown"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {m.quota.length === 0 && <p className="text-muted">No runtime has reported quota.</p>}
        <h3 className="mt-4 mb-1 font-semibold">Utilization of windows that reset in this period</h3>
        <table className="w-full text-left tabular-nums">
          <thead className="text-sm text-muted">
            <tr>
              <th className="font-normal">Runtime</th>
              <th className="font-normal">Window</th>
              <th className="font-normal">Windows</th>
              <th className="font-normal">Used before reset</th>
              <th className="font-normal">Expired unused</th>
            </tr>
          </thead>
          <tbody>
            {m.utilization.map((u) => (
              <tr key={`${u.runtime}/${u.window}`}>
                <td>{u.runtime}</td>
                <td>{u.window}</td>
                <td>{u.windows}</td>
                <td>{pctText(u.usedPct)}</td>
                <td>{pctText(u.expiredUnusedPct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Cost">
        <div className="flex flex-wrap gap-x-10 gap-y-4">
          <Stat label="Cost per merged card" value={costText(m.costPerCard.overall.perCardUsd)} />
          <Stat label="Waste: cancelled cards" value={costText(m.waste.cancelledUsd)} />
          <Stat label="Waste: failed attempts" value={costText(m.waste.failedAttemptsUsd)} />
          <Stat label="Waste: total" value={costText(m.waste.totalUsd)} />
          <Stat label="Rework ratio" value={ratioText(m.reworkRatio)} />
          <Stat label="Cache hit ratio" value={ratioText(m.cacheHitRatio)} />
        </div>
        <h3 className="mt-4 mb-1 font-semibold">API-equivalent cost per day</h3>
        {m.costPerDay.length === 0 ? (
          <p className="text-muted">No model call in this period.</p>
        ) : (
          <table className="w-full text-left tabular-nums">
            <thead className="text-sm text-muted">
              <tr>
                <th className="font-normal">Day (UTC)</th>
                <th className="font-normal">Calls</th>
                <th className="font-normal">Cost</th>
              </tr>
            </thead>
            <tbody>
              {m.costPerDay.map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td>
                  <td>{d.calls}</td>
                  <td>{costText(d.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="Cost per merged card">
        <div className="grid gap-6 md:grid-cols-3">
          <Groups title="By project" groups={m.costPerCard.byProject} />
          <Groups title="By model" groups={m.costPerCard.byModel} />
          <Groups title="By role / phase" groups={m.costPerCard.byPhase} />
        </div>
      </Section>

      <Section title="Where cards spend their time">
        {m.cardTime.length === 0 ? (
          <p className="text-muted">No card had a phase in this period: no data.</p>
        ) : (
          <table className="w-full text-left tabular-nums">
            <thead className="text-sm text-muted">
              <tr>
                <th className="font-normal">Card</th>
                <th className="font-normal">Type</th>
                <th className="font-normal">Working</th>
                <th className="font-normal">Waiting</th>
                <th className="font-normal">Total</th>
                <th className="font-normal">Waiting share</th>
              </tr>
            </thead>
            <tbody>
              {cardTimeRows(m.cardTime).map((r) => (
                <tr key={r.key}>
                  <td>
                    {r.card}
                    {r.running && <span className="ml-2 text-sm text-muted">running</span>}
                  </td>
                  <td>{r.type}</td>
                  <td>{r.working}</td>
                  <td>{r.waiting}</td>
                  <td>{r.total}</td>
                  <td>{r.share}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <h3 className="mt-4 mb-1 font-semibold">Median time per phase and card type</h3>
        {m.phaseMedians.length === 0 ? (
          <p className="text-muted">No phase in this period: no data.</p>
        ) : (
          <table className="w-full text-left tabular-nums">
            <thead className="text-sm text-muted">
              <tr>
                <th className="font-normal">Card type</th>
                <th className="font-normal">Phase</th>
                <th className="font-normal">Median</th>
                <th className="font-normal">n</th>
                <th className="font-normal">Backfilled</th>
              </tr>
            </thead>
            <tbody>
              {phaseMedianRows(m.phaseMedians).map((r) => (
                <tr key={r.key}>
                  <td>{r.type}</td>
                  <td>{r.phase}</td>
                  <td>{r.median}</td>
                  <td>{r.n}</td>
                  <td>{r.backfilled}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="Flow">
        <div className="flex flex-wrap gap-x-10 gap-y-4">
          <Stat label="Merged cards" value={String(m.throughput.merged)} />
          <Stat label="Merged per day" value={(Math.round(m.throughput.perDay * 100) / 100).toString()} />
          <Stat label="Median lead time, Ready to merged" value={durationText(m.leadTime.medianMs)} />
          <Stat label="Lead time samples" value={String(m.leadTime.samples)} />
        </div>
      </Section>
    </>
  );
}

function storedRange(): UsageRange {
  try {
    return parseRange(localStorage.getItem(RANGE_KEY));
  } catch {
    return parseRange(null);
  }
}

/** What the plan and the ledger say: quota, cost and flow over 24 h, 7 d or 30 d. */
export function UsagePage() {
  const [range, setRange] = useState<UsageRange>(storedRange);
  const usage = useUsageMetrics(range);
  const choose = (next: UsageRange) => {
    setRange(next);
    try {
      localStorage.setItem(RANGE_KEY, next);
    } catch {
      // The choice is only not remembered.
    }
  };
  return (
    <div className="mx-auto max-w-5xl p-4">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <h1 className="text-2xl font-semibold">Usage</h1>
        <div role="tablist" aria-label="Period" className="flex gap-2">
          {USAGE_RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={r === range}
              onClick={() => choose(r)}
              className={clsx(
                "rounded-lg border px-3 py-1 transition-colors",
                r === range ? "border-accent bg-accent-soft" : "border-border hover:text-hover",
              )}
            >
              {RANGE_LABEL[r]}
            </button>
          ))}
        </div>
      </div>
      <p className="text-muted">
        Costs are API-equivalent, from the usage ledger. A value boros cannot know is shown as unknown, never
        as zero.
      </p>
      {usage.isPending && (
        <p role="status" className="mt-4 text-muted">
          Loading…
        </p>
      )}
      {usage.error && (
        <p role="alert" className="mt-4 text-danger">
          Could not load usage: {usage.error.message}
        </p>
      )}
      {usage.data && <Metrics m={usage.data} />}
    </div>
  );
}
