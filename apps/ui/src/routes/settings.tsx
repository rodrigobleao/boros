import {
  EVENTS,
  NOTIFICATION_LEVELS,
  PERIODS,
  type ScheduleRule,
  type Settings,
  WEEKDAYS,
} from "@boros/shared";
import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { ModelPerformance } from "../components/ModelPerformance";
import { ReleaseMajor } from "../components/ReleaseMajor";
import { AI_PATH, consumeSavedAiPage, hashOpensAiPage } from "../lib/ai-links";
import { api } from "../lib/api";
import { useHeart } from "../lib/hooks";
import {
  loadOpenSections,
  SETTING_CHOICES,
  SETTINGS_SECTIONS,
  sectionFromHash,
  toggleSection,
} from "../lib/settings-sections";

interface SettingsResponse {
  values: Settings;
  defaults: Settings;
  overrides: Record<string, unknown>;
}

const RATIO_KEYS = new Set(["stopAtUsage", "cpuLimit", "memoryLimit", "budgetAlert"]);

/** Settings of a card that are token budgets: kept in the settings schema, never shown. */
const HIDDEN_CARD_KEYS = new Set(["defaultTokenBudget", "budgetAlert"]);

function setAt(path: string[], value: unknown): Record<string, unknown> {
  return path.reduceRight<unknown>((acc, k) => ({ [k]: acc }), value) as Record<string, unknown>;
}

export function Leaf({
  path,
  value,
  fallback,
  overridden,
  onSave,
  onReset,
}: {
  path: string[];
  value: unknown;
  fallback: unknown;
  overridden: boolean;
  onSave: (v: unknown) => void;
  onReset: () => void;
}): React.JSX.Element {
  const key = path[path.length - 1] ?? "";
  const [draft, setDraft] = useState<string>(
    Array.isArray(value) ? (value as unknown[]).join(", ") : String(value),
  );
  const label = key.replace(/([A-Z])/g, " $1").toLowerCase();
  const choices = SETTING_CHOICES[path.join(".")];
  let input: React.ReactNode;
  if (choices && typeof value === "string") {
    input = (
      <select
        value={value}
        onChange={(e) => onSave(e.target.value)}
        className="rounded-lg border border-border bg-input px-2 py-1"
      >
        {choices.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    );
  } else if (typeof value === "boolean") {
    input = (
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => onSave(e.target.checked)}
        className="h-5 w-5 accent-accent"
      />
    );
  } else if (typeof value === "number") {
    const ratio = RATIO_KEYS.has(key);
    input = (
      <span className="flex items-center gap-1">
        <input
          type="number"
          value={ratio ? Math.round(Number(draft) * 100) : draft}
          step={1}
          onChange={(e) => setDraft(String(ratio ? Number(e.target.value) / 100 : e.target.value))}
          onBlur={() => Number(draft) !== value && onSave(Number(draft))}
          className="w-28 rounded-lg border border-border bg-input px-2 py-1 text-right"
        />
        {ratio && "%"}
      </span>
    );
  } else if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
    input = (
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() =>
          onSave(
            draft
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          )
        }
        className="w-full min-w-0 rounded-lg border border-border bg-input px-2 py-1"
      />
    );
  } else {
    input = (
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== value && onSave(draft)}
        className="w-56 rounded-lg border border-border bg-input px-2 py-1"
      />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
      <span className="w-52 capitalize">{label}</span>
      <span className="min-w-0 flex-1">{input}</span>
      <span className="text-xs text-muted">
        {overridden ? (
          <button type="button" onClick={onReset} className="underline hover:text-hover transition-colors">
            Reset to{" "}
            {Array.isArray(fallback) ? (fallback as unknown[]).join(", ") || "none" : String(fallback)}
          </button>
        ) : (
          "default"
        )}
      </span>
    </div>
  );
}

const field = "rounded-lg border border-border bg-background px-2 py-1";

function ScheduleEditor({ rules, onSave }: { rules: ScheduleRule[]; onSave: (r: ScheduleRule[]) => void }) {
  const update = (i: number, patch: Partial<ScheduleRule>) =>
    onSave(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-2">
      {rules.map((r, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: rules are ordered and have no identity
          key={i}
          className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-2 text-sm"
        >
          <div className="flex gap-1">
            {WEEKDAYS.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={r.days.includes(d)}
                onClick={() => {
                  const days = r.days.includes(d) ? r.days.filter((x) => x !== d) : [...r.days, d];
                  if (days.length > 0) update(i, { days: WEEKDAYS.filter((w) => days.includes(w)) });
                }}
                className={
                  r.days.includes(d)
                    ? "rounded-md bg-accent px-1.5 py-0.5 text-on-accent capitalize"
                    : "rounded-md px-1.5 py-0.5 text-muted capitalize"
                }
              >
                {d}
              </button>
            ))}
          </div>
          <input
            type="time"
            value={r.from}
            onChange={(e) => update(i, { from: e.target.value })}
            className={field}
            aria-label="From"
          />
          <span className="text-muted">to</span>
          <input
            type="time"
            value={r.to}
            onChange={(e) => update(i, { to: e.target.value })}
            className={field}
            aria-label="To"
          />
          <select
            value={r.period}
            onChange={(e) => update(i, { period: e.target.value as ScheduleRule["period"] })}
            className={field}
            aria-label="Period"
          >
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {p} time
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onSave(rules.filter((_, j) => j !== i))}
            className="ml-auto text-muted underline hover:text-hover transition-colors"
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() =>
          onSave([
            ...rules,
            { days: ["mon", "tue", "wed", "thu", "fri"], from: "09:00", to: "18:00", period: "work" },
          ])
        }
        className="self-start rounded-lg border border-border px-3 py-1 text-sm hover:text-hover hover:border-hover transition-colors"
      >
        Add hours
      </button>
    </div>
  );
}

/** What each level does (ADR 0026). */
const LEVEL_HELP = {
  passive: "never pushes: the notification center and the digest only",
  active: "pushes in work and awake time",
  time_sensitive: "pushes in every period, sleep included",
} as const;

function Notifications({ n, onSave }: { n: Settings["notifications"]; onSave: (patch: unknown) => void }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h3 className="mb-2 font-semibold">Levels</h3>
        <ul className="text-sm text-muted">
          {NOTIFICATION_LEVELS.map((l) => (
            <li key={l}>
              <span className="font-semibold">{l.replace("_", " ")}</span>: {LEVEL_HELP[l]}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="mb-1 font-semibold">Hours</h3>
        <p className="mb-2 text-sm text-muted">
          Rules are checked in order; anything not covered is {n.defaultPeriod} time.
        </p>
        <ScheduleEditor rules={n.schedule} onSave={(schedule) => onSave({ notifications: { schedule } })} />
      </div>
      <div>
        <h3 className="mb-2 font-semibold">Events</h3>
        <div className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
          {EVENTS.map((e) => (
            <label key={e} className="flex items-center justify-between gap-2 text-sm">
              <span>{e.replace(/[._]/g, " ")}</span>
              <select
                value={n.events[e]}
                onChange={(ev) => onSave({ notifications: { events: { [e]: ev.target.value } } })}
                className="rounded-lg border border-border bg-input px-2 py-1"
              >
                {NOTIFICATION_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {l.replace("_", " ")}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="h-5 w-5 accent-accent"
          checked={n.digestAt === null}
          onChange={(e) => onSave({ notifications: { digestAt: e.target.checked ? null : "08:00" } })}
        />
        Send each project's digest when sleep time ends
      </label>
      {n.digestAt !== null && (
        <label className="flex items-center gap-2 text-sm">
          Digest at
          <input
            type="time"
            value={n.digestAt}
            onChange={(e) => e.target.value && onSave({ notifications: { digestAt: e.target.value } })}
            className="rounded-lg border border-border bg-input px-2 py-1"
          />
        </label>
      )}
    </div>
  );
}

function CollapsibleSection({
  title,
  help,
  open,
  onToggle,
  children,
}: {
  title: string;
  help: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section className="mb-4 rounded-2xl bg-surface">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-help`}
          onClick={onToggle}
          className="flex w-full items-center gap-3 rounded-2xl p-4 text-left hover:text-hover transition-colors"
        >
          <span className="min-w-0 flex-1">
            <span id={`${id}-title`} className="block text-lg font-semibold">
              {title}
            </span>
            <span id={`${id}-help`} className="block text-sm text-muted">
              {help}
            </span>
          </span>
          <span
            aria-hidden="true"
            className={`text-2xl text-muted transition-transform ${open ? "rotate-90" : ""}`}
          >
            ›
          </span>
        </button>
      </h2>
      {/* Hidden rather than unmounted, so a collapsed section keeps what was typed in it. */}
      <div id={`${id}-body`} hidden={!open} className="px-4 pb-4">
        {children}
      </div>
    </section>
  );
}

export function useSettingsEditor(): {
  q: UseQueryResult<SettingsResponse>;
  error: string | null;
  save: (patch: unknown) => Promise<boolean>;
  reset: (path: string) => Promise<void>;
} {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["settings"],
    queryFn: () => api<SettingsResponse>("GET", "/api/settings"),
  });
  const [error, setError] = useState<string | null>(null);
  /** Saves a change; false when the heart refused it (the error shows at the top). */
  async function save(patch: unknown): Promise<boolean> {
    let ok = true;
    try {
      await api("PUT", "/api/settings", patch);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      ok = false;
    }
    await qc.invalidateQueries({ queryKey: ["settings"] });
    await qc.invalidateQueries({ queryKey: ["settings-log"] });
    await qc.invalidateQueries({ queryKey: ["state"] });
    return ok;
  }
  async function reset(path: string) {
    await api("POST", "/api/settings/reset", { path });
    await qc.invalidateQueries({ queryKey: ["settings"] });
    await qc.invalidateQueries({ queryKey: ["settings-log"] });
  }

  return { q, error, save, reset };
}

export function SettingsPage() {
  const { q, error, save, reset } = useSettingsEditor();
  const log = useQuery({
    queryKey: ["settings-log"],
    queryFn: () =>
      api<Array<{ at: string; path: string; from: unknown; to: unknown }>>("GET", "/api/settings/changelog"),
  });
  const heart = useHeart();
  const performanceProject = heart.data?.projects?.[0]?.slug;
  const [openSections, setOpenSections] = useState(() => loadOpenSections());
  const navigate = useNavigate();
  // A link to a section opens it; one to what the AI page now holds (#ai, #ais, #roles, #runtimes) goes there.
  useEffect(() => {
    const open = () => {
      if (hashOpensAiPage(window.location.hash)) {
        void navigate({ to: AI_PATH, replace: true });
        return;
      }
      const id = sectionFromHash(window.location.hash);
      if (id) setOpenSections((current) => (current.has(id) ? current : toggleSection(current, id)));
    };
    const saved = consumeSavedAiPage();
    if (saved && !window.location.hash) void navigate({ to: saved, replace: true });
    else open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [navigate]);
  const collapsible = (id: string) => ({
    open: openSections.has(id),
    onToggle: () => setOpenSections(toggleSection(openSections, id)),
  });

  if (!q.data) return <p className="p-6 text-muted">Loading…</p>;
  const { values, defaults, overrides } = q.data;

  const leaves = (
    obj: Record<string, unknown>,
    def: Record<string, unknown>,
    path: string[],
  ): React.JSX.Element[] =>
    Object.entries(obj).flatMap(([k, v]) => {
      const p = [...path, k];
      if (v && typeof v === "object" && !Array.isArray(v) && path[0] !== "feast")
        return leaves(v as Record<string, unknown>, (def?.[k] ?? {}) as Record<string, unknown>, p);
      if (path[0] === "feast" && k === "shares") return [];
      // Cards run on what they cost, never on a token budget: the UI shows none.
      if (path[0] === "cards" && HIDDEN_CARD_KEYS.has(k)) return [];
      return [
        <Leaf
          key={`${p.join(".")}:${JSON.stringify(v)}`}
          path={p}
          value={v}
          fallback={def?.[k]}
          overridden={Object.keys(overrides).some(
            (o) => o === p.join(".") || o.startsWith(`${p.join(".")}.`),
          )}
          onSave={(nv) => void save(setAt(p, nv))}
          onReset={() => void reset(p.join("."))}
        />,
      ];
    });

  return (
    <div className="mx-auto max-w-4xl p-4">
      <h1 className="mb-1 text-2xl font-semibold">Settings</h1>
      <p className="mb-4 text-muted">
        Every value can be changed and reset to its default. Changes are saved to your boros-settings
        repository.
      </p>
      {error && (
        <p className="sticky top-0 mb-3 rounded-lg bg-warning-soft px-3 py-2 text-warning">{error}</p>
      )}

      <CollapsibleSection
        title="Notifications"
        help="The level of each event, which decides when it pushes, and when the digest is sent."
        {...collapsible("notifications")}
      >
        <Notifications n={values.notifications} onSave={(p) => void save(p)} />
      </CollapsibleSection>

      <section className="mb-4 rounded-2xl bg-surface p-4">
        <h2 className="text-lg font-semibold">AI</h2>
        <p className="text-sm text-muted">
          The runtimes, the AIs, the routing matrix and who takes a card have their own page.{" "}
          <Link to="/ai" className="underline hover:text-hover transition-colors">
            Open the AI page
          </Link>
        </p>
      </section>

      {performanceProject && <ModelPerformance project={performanceProject} />}

      {SETTINGS_SECTIONS.map((s) => (
        <CollapsibleSection key={s.key} title={s.title} help={s.help} {...collapsible(s.key)}>
          <div className="divide-y divide-border">
            {leaves(
              { [s.key]: values[s.key] } as Record<string, unknown>,
              { [s.key]: defaults[s.key] } as Record<string, unknown>,
              [],
            )}
          </div>
        </CollapsibleSection>
      ))}

      <CollapsibleSection
        title="Releases"
        help="boros's own releases: when the daily one is cut, how long a release must run healthy to become stable, and the major release, which only you can ask for (Face ID)."
        {...collapsible("release")}
      >
        <div className="divide-y divide-border">
          {leaves({ release: values.release }, { release: defaults.release }, [])}
          <ReleaseMajor />
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        title="Change log"
        help="The latest changes made to these settings."
        {...collapsible("changelog")}
      >
        <ul className="text-sm">
          {(log.data ?? []).slice(0, 50).map((c) => (
            <li key={`${c.at}${c.path}`} className="py-1">
              <span className="text-muted">{new Date(c.at).toLocaleString()}</span> {c.path}:{" "}
              {JSON.stringify(c.from)} → {JSON.stringify(c.to)}
            </li>
          ))}
        </ul>
      </CollapsibleSection>
    </div>
  );
}
