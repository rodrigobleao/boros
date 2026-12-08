import {
  EFFORTS,
  type Effort,
  EVENTS,
  NOTIFICATION_LEVELS,
  PERIODS,
  RISK_LEVELS,
  ROLES,
  type RoleAssignment,
  RUNTIMES,
  type ScheduleRule,
  type Settings,
  TIERS,
  WEEKDAYS,
} from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../lib/api";
import {
  ACTION_LABELS,
  describeAssignment,
  effortNote,
  modelChoices,
  withEffort,
  withModel,
  withRuntime,
} from "../lib/models";
import { loadOpenSections, toggleSection } from "../lib/settings-sections";

interface SettingsResponse {
  values: Settings;
  defaults: Settings;
  overrides: Record<string, unknown>;
}

const SECTIONS: Array<{ key: keyof Settings; title: string; help: string }> = [
  { key: "feast", title: "Feast", help: "When eating stops and resumes." },
  { key: "alwaysFeasting", title: "Always Feasting", help: "Using leftover quota before each reset." },
  {
    key: "scheduler",
    title: "Agents",
    help: "Parallel agents adapt to your Mac and the queue; the ceiling is a safety stop.",
  },
  { key: "quality", title: "Quality", help: "Review rounds, failures, and which risks need your approval." },
  { key: "cards", title: "Cards", help: "Budgets per card." },
  {
    key: "interview",
    title: "Interview",
    help: "How the boros chat asks questions, and how many interview chats lick all keeps open at once when the judge answers (autonomous) or you do (manual).",
  },
  { key: "commands", title: "Commands", help: "Confirmations for command buttons." },
  { key: "transcripts", title: "Transcripts", help: "How long full agent transcripts are kept." },
  { key: "projects", title: "Projects", help: "Where new projects are created." },
  {
    key: "runtimes",
    title: "Models",
    help: "Which AI tools are enabled, the model used at each tier, and the other models an action may pick.",
  },
  {
    key: "roles",
    title: "Models per action",
    help: "Who does what, with which model and effort. The first enabled entry that matches the card's risk wins. Without a model of its own an entry uses its tier's; without an effort, the runtime's default. The judge answers fangs' and autonomous chats' questions instead of you: by default the runtime's strongest (reasoning) model.",
  },
  { key: "sandbox", title: "Sandbox", help: "What agents may reach. Changes ask for Face ID." },
  {
    key: "scope",
    title: "Write scope",
    help: "Protected paths: a fang's request to widen its write scope with one of them goes to the judge instead of being granted at once. Projects add their own patterns.",
  },
  { key: "web", title: "Web", help: "Port of the local server (restart needed)." },
];

const RATIO_KEYS = new Set(["stopAtUsage", "weeklyReserve", "cpuLimit", "memoryLimit", "budgetAlert"]);

function setAt(path: string[], value: unknown): Record<string, unknown> {
  return path.reduceRight<unknown>((acc, k) => ({ [k]: acc }), value) as Record<string, unknown>;
}

function Leaf({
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
}) {
  const key = path[path.length - 1] ?? "";
  const [draft, setDraft] = useState<string>(
    Array.isArray(value) ? (value as unknown[]).join(", ") : String(value),
  );
  const label = key.replace(/([A-Z])/g, " $1").toLowerCase();
  let input: React.ReactNode;
  if (typeof value === "boolean") {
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

function RolesEditor({
  roles,
  runtimes,
  onSave,
}: {
  roles: Settings["roles"];
  runtimes: Settings["runtimes"];
  onSave: (r: Settings["roles"]) => void;
}) {
  const set = (role: (typeof ROLES)[number], list: RoleAssignment[]) => onSave({ ...roles, [role]: list });
  return (
    <div className="flex flex-col divide-y divide-border">
      {ROLES.map((role) => {
        const list = roles[role] ?? [];
        return (
          <div key={role} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
            <span className="w-28 pt-1 font-semibold" title={role}>
              {ACTION_LABELS[role]}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              {list.map((a, i) => {
                const replace = (next: RoleAssignment) =>
                  set(
                    role,
                    list.map((x, j) => (j === i ? next : x)),
                  );
                const update = (patch: Partial<RoleAssignment>) => replace({ ...a, ...patch });
                const note = a.effort ? effortNote(a.runtime) : null;
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: order is the priority
                  <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="w-5 text-muted">{i + 1}.</span>
                    <select
                      value={a.runtime}
                      onChange={(e) =>
                        replace(withRuntime(a, runtimes, e.target.value as RoleAssignment["runtime"]))
                      }
                      className={field}
                      aria-label={`${role} runtime`}
                    >
                      {RUNTIMES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                          {runtimes[r]?.enabled ? "" : " (off)"}
                        </option>
                      ))}
                    </select>
                    <select
                      value={a.tier}
                      onChange={(e) => update({ tier: e.target.value as RoleAssignment["tier"] })}
                      className={field}
                      aria-label={`${role} tier`}
                    >
                      {TIERS.map((t) => (
                        <option key={t} value={t}>
                          {t} · {runtimes[a.runtime]?.tiers[t]}
                        </option>
                      ))}
                    </select>
                    <select
                      value={a.model ?? ""}
                      onChange={(e) => replace(withModel(a, e.target.value))}
                      className={field}
                      aria-label={`${role} model`}
                    >
                      <option value="">tier's model</option>
                      {modelChoices(runtimes, a.runtime).map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <select
                      value={a.effort ?? ""}
                      onChange={(e) => replace(withEffort(a, e.target.value as Effort | ""))}
                      className={field}
                      aria-label={`${role} effort`}
                    >
                      <option value="">default effort</option>
                      {EFFORTS.map((x) => (
                        <option key={x} value={x}>
                          {x}
                        </option>
                      ))}
                    </select>
                    <span className="text-muted">= {describeAssignment(a, runtimes)}</span>
                    <span className="text-muted">for</span>
                    {RISK_LEVELS.map((r) => {
                      const on = !a.risks || a.risks.length === 0 || a.risks.includes(r);
                      return (
                        <label key={r} className="flex items-center gap-1">
                          <input
                            type="checkbox"
                            className="accent-accent"
                            checked={on}
                            onChange={() => {
                              const cur = !a.risks || a.risks.length === 0 ? [...RISK_LEVELS] : a.risks;
                              const next = on ? cur.filter((x) => x !== r) : [...cur, r];
                              if (next.length === 0) return;
                              update({
                                risks:
                                  next.length === RISK_LEVELS.length
                                    ? undefined
                                    : RISK_LEVELS.filter((x) => next.includes(x)),
                              });
                            }}
                          />
                          {r}
                        </label>
                      );
                    })}
                    {list.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          set(
                            role,
                            list.filter((_, j) => j !== i),
                          )
                        }
                        className="text-muted underline hover:text-hover transition-colors"
                      >
                        Remove
                      </button>
                    )}
                    {note && <p className="w-full pl-7 text-muted">{note}</p>}
                  </div>
                );
              })}
              <button
                type="button"
                onClick={() => set(role, [...list, { runtime: "claude", tier: "standard" }])}
                className="self-start text-sm text-link underline hover:text-hover transition-colors"
              >
                Add fallback
              </button>
            </div>
          </div>
        );
      })}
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

export function SettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["settings"],
    queryFn: () => api<SettingsResponse>("GET", "/api/settings"),
  });
  const log = useQuery({
    queryKey: ["settings-log"],
    queryFn: () =>
      api<Array<{ at: string; path: string; from: unknown; to: unknown }>>("GET", "/api/settings/changelog"),
  });
  const [error, setError] = useState<string | null>(null);
  const [openSections, setOpenSections] = useState(() => loadOpenSections());
  const collapsible = (id: string) => ({
    open: openSections.has(id),
    onToggle: () => setOpenSections(toggleSection(openSections, id)),
  });

  async function save(patch: unknown) {
    try {
      await api("PUT", "/api/settings", patch);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    await qc.invalidateQueries({ queryKey: ["settings"] });
    await qc.invalidateQueries({ queryKey: ["settings-log"] });
    await qc.invalidateQueries({ queryKey: ["state"] });
  }
  async function reset(path: string) {
    await api("POST", "/api/settings/reset", { path });
    await qc.invalidateQueries({ queryKey: ["settings"] });
    await qc.invalidateQueries({ queryKey: ["settings-log"] });
  }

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

      {SECTIONS.map((s) => (
        <CollapsibleSection key={s.key} title={s.title} help={s.help} {...collapsible(s.key)}>
          {s.key === "roles" ? (
            <RolesEditor
              roles={values.roles}
              runtimes={values.runtimes}
              onSave={(roles) => void save({ roles })}
            />
          ) : (
            <div className="divide-y divide-border">
              {leaves(
                { [s.key]: values[s.key] } as Record<string, unknown>,
                { [s.key]: defaults[s.key] } as Record<string, unknown>,
                [],
              )}
            </div>
          )}
        </CollapsibleSection>
      ))}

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
