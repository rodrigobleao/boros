import {
  EFFORTS,
  type Effort,
  RISK_LEVELS,
  ROLES,
  type Role,
  type RoleAssignment,
  RUNTIMES,
  type RuntimeHealth,
  type RuntimeId,
  type Settings,
} from "@boros/shared";
import {
  ACTION_LABELS,
  assignedModel,
  effortNote,
  type InForce,
  inForce,
  modelChoices,
  pickableModels,
  withEffort,
  withModel,
  withRuntime,
} from "../lib/models";

const field = "rounded-lg border border-border bg-background px-2 py-1";
const textButton = "underline hover:text-hover transition-colors";

const STATE_LABELS: Record<RuntimeHealth["state"], string> = {
  ready: "logged in · healthy",
  logged_out: "not logged in",
  not_installed: "not installed",
  unknown: "login unknown",
};

export interface SettingsAiProps {
  runtimes: Settings["runtimes"];
  roles: Settings["roles"];
  /** Undefined while the tools are being checked. */
  health: readonly RuntimeHealth[] | undefined;
  /** Why the tools could not be checked. */
  healthError: string | null;
  /** Whether the user changed this action from its default. */
  overridden: (role: Role) => boolean;
  onEnable: (runtime: RuntimeId, enabled: boolean) => void;
  onRoles: (roles: Settings["roles"]) => void;
  onReset: (role: Role) => void;
  /** The editor of the models a tool offers besides its own. */
  extraModels: (runtime: RuntimeId) => React.ReactNode;
}

function Tools({ runtimes, health, healthError, onEnable, extraModels }: SettingsAiProps) {
  return (
    <div>
      <h3 className="font-semibold">Tools</h3>
      {healthError && <p className="text-sm text-warning">Could not check the tools: {healthError}</p>}
      <ul className="divide-y divide-border">
        {RUNTIMES.map((id) => {
          const tool = health?.find((t) => t.runtime === id);
          const { enabled } = runtimes[id];
          return (
            <li key={id} data-tool={id} className="flex flex-col gap-1 py-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <label className="flex w-40 items-center gap-2 font-semibold">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-accent"
                    checked={enabled}
                    onChange={(e) => onEnable(id, e.target.checked)}
                    aria-label={`${id} enabled`}
                  />
                  {id}
                </label>
                <span className="text-sm text-muted">{enabled ? "on" : "off"}</span>
                {tool ? (
                  <span className={tool.state === "ready" ? "text-sm" : "text-sm text-warning"}>
                    {STATE_LABELS[tool.state]}
                  </span>
                ) : (
                  !healthError && <span className="text-sm text-muted">checking…</span>
                )}
                {tool && <span className="text-sm text-muted">{tool.version ?? tool.detail}</span>}
              </div>
              {tool && tool.state !== "ready" && tool.version && (
                <p className="text-sm text-muted">{tool.detail}</p>
              )}
              {tool && !tool.isolated && (
                <p className="text-sm text-muted">
                  Sandbox not proven: it takes no implementation or handoff until `boros doctor --isolation`
                  passes.
                </p>
              )}
              <p className="text-sm text-muted">
                Models: {(tool?.models ?? modelChoices(runtimes, id)).join(", ")}
              </p>
              {extraModels(id)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function inForceText(lines: InForce[]): string {
  return lines
    .map((line) => {
      const what = line.runs ? `${line.runs.label} (${line.runs.runtime})` : "no enabled tool can take it";
      return line.risks ? `${line.risks.join(", ")} risk: ${what}` : what;
    })
    .join(" · ");
}

function ActionRow({ role, ...p }: SettingsAiProps & { role: Role }) {
  const list = p.roles[role] ?? [];
  const set = (next: RoleAssignment[]) => p.onRoles({ ...p.roles, [role]: next });
  const isolated = (r: RuntimeId) => p.health?.find((t) => t.runtime === r)?.isolated ?? true;
  return (
    <li data-action={role} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
      <span className="w-28 pt-1 font-semibold" title={role}>
        {ACTION_LABELS[role]}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="pt-1 text-sm">In force: {inForceText(inForce(role, list, p.runtimes, isolated))}</p>
        {list.map((a, i) => {
          const replace = (next: RoleAssignment) => set(list.map((x, j) => (j === i ? next : x)));
          const note = a.effort ? effortNote(a.runtime) : null;
          const offered = p.health?.find((t) => t.runtime === a.runtime)?.models;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: order is the priority
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="w-5 text-muted">{i + 1}.</span>
              <select
                value={a.runtime}
                onChange={(e) => replace(withRuntime(a, p.runtimes, e.target.value as RuntimeId))}
                className={field}
                aria-label={`${role} tool`}
              >
                {RUNTIMES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                    {p.runtimes[r].enabled ? "" : " (off)"}
                  </option>
                ))}
              </select>
              <select
                value={assignedModel(a, p.runtimes)}
                onChange={(e) => replace(withModel(a, e.target.value))}
                className={field}
                aria-label={`${role} model`}
              >
                {pickableModels(a, p.runtimes, offered).map((m) => (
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
                        replace({
                          ...a,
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
                  onClick={() => set(list.filter((_, j) => j !== i))}
                  className={`text-muted ${textButton}`}
                >
                  Remove
                </button>
              )}
              {note && <p className="w-full pl-7 text-muted">{note}</p>}
            </div>
          );
        })}
        <div className="flex gap-4 text-sm">
          <button
            type="button"
            onClick={() => set([...list, { runtime: "claude", tier: "standard" }])}
            className={`text-link ${textButton}`}
          >
            Add fallback
          </button>
          {p.overridden(role) && (
            <button type="button" onClick={() => p.onReset(role)} className={`text-muted ${textButton}`}>
              Reset to default
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

/** The AI tab of Settings: the tools available, and the model and effort of each action. */
export function SettingsAi(props: SettingsAiProps) {
  return (
    <div className="flex flex-col gap-6">
      <Tools {...props} />
      <div>
        <h3 className="font-semibold">Models per action</h3>
        <p className="text-sm text-muted">
          The first entry on an enabled tool that matches the card's risk wins. The judge answers fangs' and
          autonomous chats' questions instead of you. A change applies from the action's next session.
        </p>
        <ul className="divide-y divide-border">
          {ROLES.map((role) => (
            <ActionRow key={role} role={role} {...props} />
          ))}
        </ul>
      </div>
    </div>
  );
}
