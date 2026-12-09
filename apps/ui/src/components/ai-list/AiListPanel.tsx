import {
  type AiEntry,
  type AiListView,
  type AiPreview,
  EFFORTS,
  type Effort,
  RISK_LEVELS,
  type Risk,
  ROLES,
  type Settings,
  supportsEffort,
} from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  AUTH_LABELS,
  addAi,
  blockedReason,
  commitList,
  healthLabel,
  healthTone,
  quotaLabel,
  removeQuestion,
  reorder,
} from "../../lib/ai-list";
import { api } from "../../lib/api";
import { ACTION_LABELS, describeEntry, moveEntry, toggleRole, withEffort, withModel } from "../../lib/models";
import { WhoTakesThis } from "./WhoTakesThis";

const field = "min-h-6 rounded-lg border border-border bg-background px-2 py-1";
const small =
  "min-h-6 min-w-6 rounded px-1 text-muted underline hover:text-hover transition-colors disabled:no-underline disabled:opacity-50";

/** The AI list: order, roles, risk ceiling, health and quota, and who takes each role (UI-17). */
export function AiListPanel({
  ais,
  runtimes,
  onError,
}: {
  ais: AiEntry[];
  runtimes: Settings["runtimes"];
  onError: (message: string | null) => void;
}) {
  const qc = useQueryClient();
  const key = JSON.stringify(ais);
  const view = useQuery({
    queryKey: ["ai-list", key],
    queryFn: () => api<AiListView>("GET", "/api/ai-list"),
    refetchInterval: 30_000,
  });
  const preview = useQuery({
    queryKey: ["ai-list-preview", key],
    queryFn: () => api<AiPreview>("POST", "/api/ai-list/preview", { ais }),
  });
  const [dragging, setDragging] = useState<number | null>(null);
  const [adding, setAdding] = useState<{ runtime: string; model: string }>({ runtime: "", model: "" });

  async function commit(next: AiEntry[]) {
    try {
      const saved = await commitList(next, {
        preview: (list) => api<AiPreview>("POST", "/api/ai-list/preview", { ais: list }),
        confirm: (message) => window.confirm(message),
        save: async (list) => {
          await api("PUT", "/api/settings", { ais: list });
        },
      });
      onError(null);
      if (saved) {
        await qc.invalidateQueries({ queryKey: ["settings"] });
        await qc.invalidateQueries({ queryKey: ["settings-log"] });
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  }

  const addable = view.data?.addable ?? [];
  const chosen = addable.find((a) => a.runtime === adding.runtime) ?? addable[0];
  const model = chosen?.models.includes(adding.model) ? adding.model : (chosen?.models[0] ?? "");

  return (
    <div className="flex flex-col gap-6">
      <ul className="flex flex-col divide-y divide-border">
        {ais.map((e, i) => {
          const live = view.data?.entries.find((x) => x.id === e.id);
          const replace = (next: AiEntry) => void commit(ais.map((x, j) => (j === i ? next : x)));
          const models = [
            ...new Set([e.model, ...(addable.find((a) => a.runtime === e.runtime)?.models ?? [])]),
          ];
          return (
            <li
              key={e.id}
              className={`flex flex-col gap-2 py-3 text-sm ${dragging === i ? "opacity-50" : ""}`}
              onDragOver={(ev) => {
                if (dragging !== null) ev.preventDefault();
              }}
              onDrop={(ev) => {
                ev.preventDefault();
                if (dragging !== null) void commit(reorder(ais, dragging, i));
                setDragging(null);
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  draggable
                  aria-label={`Drag ${e.id} to reorder`}
                  onDragStart={(ev) => {
                    setDragging(i);
                    ev.dataTransfer.effectAllowed = "move";
                    const row = ev.currentTarget.closest("li");
                    if (row) ev.dataTransfer.setDragImage(row, 0, 0);
                  }}
                  onDragEnd={() => setDragging(null)}
                  className="min-h-6 min-w-6 cursor-grab text-muted hover:text-hover"
                >
                  ⠿
                </button>
                <span className="w-5 text-muted">{i + 1}.</span>
                <span className="font-semibold">{e.id}</span>
                <span className="text-muted">= {describeEntry(e)}</span>
                <span className="flex-1" />
                <button
                  type="button"
                  disabled={i === 0}
                  aria-label={`Move ${e.id} up`}
                  onClick={() => void commit(moveEntry(ais, i, -1))}
                  className={small}
                >
                  Move up
                </button>
                <button
                  type="button"
                  disabled={i === ais.length - 1}
                  aria-label={`Move ${e.id} down`}
                  onClick={() => void commit(moveEntry(ais, i, 1))}
                  className={small}
                >
                  Move down
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${e.id}`}
                  onClick={() => {
                    if (window.confirm(removeQuestion(e))) void commit(ais.filter((_, j) => j !== i));
                  }}
                  className={small}
                >
                  Remove
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-7">
                <span>{AUTH_LABELS[e.authKind]}</span>
                {live ? (
                  <>
                    <span className={healthTone(live.health)}>{healthLabel(live.health)}</span>
                    <span className="text-muted">{quotaLabel("Session", live.quota.session)}</span>
                    <span className="text-muted">{quotaLabel("Weekly", live.quota.weekly)}</span>
                  </>
                ) : (
                  <span className="text-muted">Loading status…</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-7">
                <select
                  value={e.model}
                  onChange={(ev) => replace(withModel(e, ev.target.value))}
                  className={field}
                  aria-label={`${e.id} model`}
                >
                  {models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                {supportsEffort(e.runtime) && (
                  <select
                    value={e.effort ?? ""}
                    onChange={(ev) => replace(withEffort(e, ev.target.value as Effort | ""))}
                    className={field}
                    aria-label={`${e.id} effort`}
                  >
                    <option value="">default effort</option>
                    {EFFORTS.map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-muted">trusted up to</span>
                <select
                  value={e.riskCeiling}
                  onChange={(ev) => replace({ ...e, riskCeiling: ev.target.value as Risk })}
                  className={field}
                  aria-label={`${e.id} risk ceiling`}
                >
                  {RISK_LEVELS.map((r) => (
                    <option key={r} value={r}>
                      {r} risk
                    </option>
                  ))}
                </select>
              </div>
              <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-7">
                <legend className="sr-only">{`${e.id} roles`}</legend>
                <span className="text-muted">Roles</span>
                {ROLES.map((role) => {
                  const why = blockedReason(preview.data, e.id, role);
                  return (
                    <label
                      key={role}
                      className={`flex min-h-6 items-center gap-1 ${why ? "text-muted" : ""}`}
                      title={why ?? role}
                    >
                      <input
                        type="checkbox"
                        className="accent-accent"
                        checked={e.roles.includes(role)}
                        disabled={why !== null}
                        onChange={() => replace(toggleRole(e, role))}
                      />
                      {ACTION_LABELS[role]}
                      {why && <span className="text-warning">({why})</span>}
                    </label>
                  );
                })}
              </fieldset>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {chosen ? (
          <>
            <select
              value={chosen.runtime}
              onChange={(ev) => setAdding({ runtime: ev.target.value, model: "" })}
              className={field}
              aria-label="New AI runtime"
            >
              {addable.map((a) => (
                <option key={a.runtime} value={a.runtime}>
                  {a.runtime} ({AUTH_LABELS[a.authKind].toLowerCase()})
                </option>
              ))}
            </select>
            <select
              value={model}
              onChange={(ev) => setAdding({ runtime: chosen.runtime, model: ev.target.value })}
              className={field}
              aria-label="New AI model"
            >
              {chosen.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void commit(addAi(ais, addable, chosen.runtime, model, runtimes))}
              className="min-h-6 text-link underline hover:text-hover transition-colors"
            >
              Add AI
            </button>
          </>
        ) : (
          <p className="text-muted">No subscription or local runtime is installed to add an AI from.</p>
        )}
      </div>

      <div>
        <h3 className="mb-2 font-semibold">Who takes this?</h3>
        <WhoTakesThis preview={preview.data} />
      </div>
    </div>
  );
}
