import {
  type AddableAi,
  type AiEntry,
  type AiPerformance,
  type CellResolution,
  EFFORTS,
  type Effort,
  RISK_LEVELS,
  type Risk,
  ROLES,
  type Role,
  type RoutingExplanation,
  type RoutingMatrix,
  type RoutingPreview,
  type RoutingState,
  type RuntimeTool,
} from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { ACTION_LABELS, describeEntry, effortNote, withEffort } from "../lib/models";
import {
  addChoices,
  COLUMNS,
  cellChain,
  cellName,
  cellRules,
  columnLabel,
  findCell,
  linkFigures,
  moveLink,
  RULE_LABELS,
  removalQuestion,
  removeAi,
  routingPatch,
  setCell,
  sourceLabel,
  toggleAlternation,
  unusableWarning,
} from "../lib/routing";
import { Modal } from "./Modal";
import { LinkFigures } from "./routing/LinkFigures";

const field = "min-w-0 rounded-lg border border-border bg-background px-2 py-1";
const small =
  "text-muted underline hover:text-hover transition-colors disabled:no-underline disabled:opacity-50";
const chip = "rounded-md bg-warning-soft px-1.5 py-0.5 text-xs text-warning";

/** Saves a settings patch; false when the heart refused it. */
type Save = (patch: unknown) => Promise<boolean>;
type AddModel = (choice: AddableAi) => void;
const modelKey = (choice: AddableAi) => `${choice.runtime}/${choice.model}`;

/**
 * The AI page (ADR 0056, 0091): Tools (each runtime and the AIs of the catalogue) and Routing (the role × risk matrix).
 * Every change goes through `save`, which asks for Face ID like any routing setting.
 */
export function SettingsAi({ save, addModel }: { save: Save; addModel?: AddModel }) {
  const [tab, setTab] = useState<"tools" | "routing">("routing");
  const q = useQuery({ queryKey: ["routing"], queryFn: () => api<RoutingState>("GET", "/api/routing") });
  const qc = useQueryClient();
  const saveAndReload: Save = async (patch) => {
    const ok = await save(patch);
    await qc.invalidateQueries({ queryKey: ["routing"] });
    return ok;
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div role="tablist" aria-label="AI" className="flex gap-2">
        {(["routing", "tools"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={
              tab === t
                ? "rounded-lg bg-accent px-3 py-1 text-on-accent"
                : "rounded-lg border border-border px-3 py-1 hover:text-hover hover:border-hover transition-colors"
            }
          >
            {t === "tools" ? "Tools" : "Routing"}
          </button>
        ))}
      </div>
      {!q.data ? (
        <p className="text-muted">{q.error ? `Could not load: ${String(q.error)}` : "Loading…"}</p>
      ) : tab === "tools" ? (
        <Tools state={q.data} save={saveAndReload} addModel={addModel} />
      ) : (
        <Routing state={q.data} save={saveAndReload} />
      )}
    </div>
  );
}

// ---------- Tools ----------

function Tools({ state, save, addModel }: { state: RoutingState; save: Save; addModel?: AddModel }) {
  const ais = state.catalogue.map((c) => c.ai);
  const choices = addChoices(state.addable, ais);
  const [adding, setAdding] = useState("");
  const selected = choices.find((choice) => modelKey(choice) === adding) ?? choices[0];
  const [error, setError] = useState<string | null>(null);
  const remove = (id: string) => {
    const r = removeAi(ais, state.matrix, id);
    if (!r.ok) {
      setError(r.reason);
      return;
    }
    setError(null);
    if (window.confirm(removalQuestion(id, r.cells)))
      void save({ ais: r.ais, routing: { matrix: routingPatch(state.matrix, r.matrix) } });
  };
  const replace = (next: AiEntry) => void save({ ais: ais.map((e) => (e.id === next.id ? next : e)) });
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section>
        <h3 className="mb-2 font-semibold">Runtimes</h3>
        <div className="flex flex-col divide-y divide-border">
          {state.runtimes.map((t) => (
            <RuntimeRow key={t.runtime} tool={t} save={save} />
          ))}
        </div>
      </section>
      <section>
        <h3 className="mb-1 font-semibold">AIs</h3>
        <p className="mb-2 text-sm text-muted">
          Every AI the matrix may use. Health and quota are as of now; an AI that fails for availability rests
          and its cells go on with the next in their chain.
        </p>
        {error && <p className="mb-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">{error}</p>}
        <ul className="flex flex-col divide-y divide-border">
          {state.catalogue.map(({ ai, health, quota }) => {
            const note = ai.effort ? effortNote(ai.runtime) : null;
            return (
              <li key={ai.id} className="flex min-w-0 flex-col gap-1 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold break-all">{ai.id}</span>
                  <span className="text-muted">
                    {ai.runtime} {describeEntry(ai)} · {ai.family}
                  </span>
                  {health.state !== "ok" && (
                    <span className={chip}>
                      {health.state.replace("_", " ")}
                      {health.restingUntil
                        ? ` until ${new Date(health.restingUntil).toLocaleTimeString()}`
                        : ""}
                    </span>
                  )}
                  <span className="flex-1" />
                  <button type="button" onClick={() => remove(ai.id)} className={small}>
                    Remove
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={ai.effort ?? ""}
                    onChange={(ev) => replace(withEffort(ai, ev.target.value as Effort | ""))}
                    className={field}
                    aria-label={`${ai.id} effort`}
                  >
                    <option value="">default effort</option>
                    {EFFORTS.map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                  {quota && (
                    <span className="text-muted">
                      session {pct(quota.session.usedPct)} · weekly {pct(quota.weekly.usedPct)}
                    </span>
                  )}
                </div>
                {note && <p className="text-muted">{note}</p>}
              </li>
            );
          })}
        </ul>
        {addModel && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            {!selected ? (
              <span className="text-muted">
                No installed subscription or local runtime offers a model that is not in the list.
              </span>
            ) : (
              <>
                <select
                  value={modelKey(selected)}
                  onChange={(ev) => setAdding(ev.target.value)}
                  className={field}
                  aria-label="AI to add"
                >
                  {choices.map((c) => (
                    <option key={modelKey(c)} value={modelKey(c)}>
                      {c.runtime} {c.model}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => addModel(selected)}
                  className="text-link underline hover:text-hover transition-colors"
                >
                  Add AI
                </button>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

const pct = (n: number | null) => (n === null ? "?" : `${Math.round(n)}%`);

function RuntimeRow({ tool: t, save }: { tool: RuntimeTool; save: Save }) {
  const [models, setModels] = useState(t.models.join(", "));
  return (
    <div className="flex min-w-0 flex-col gap-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 font-semibold">
          <input
            type="checkbox"
            className="h-5 w-5 accent-accent"
            checked={t.enabled}
            onChange={(e) => void save({ runtimes: { [t.runtime]: { enabled: e.target.checked } } })}
          />
          {t.runtime}
        </label>
        <span className="text-muted">{t.authKind}</span>
        <span className={t.installed ? "text-muted" : chip}>
          {t.installed ? `installed${t.version ? ` ${t.version}` : ""}` : "not installed"}
        </span>
        <span className={t.login === "failed" ? chip : "text-muted"}>
          {t.login === "ok" ? "logged in" : t.login === "failed" ? "login failed" : "login unknown"}
        </span>
        <span className={t.isolated ? "text-muted" : chip}>{t.isolated ? "isolated" : "not isolated"}</span>
      </div>
      <label className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-muted">Models offered</span>
        <input
          value={models}
          onChange={(e) => setModels(e.target.value)}
          onBlur={() => {
            const list = models
              .split(",")
              .map((m) => m.trim())
              .filter(Boolean);
            if (list.join(",") !== t.models.join(","))
              void save({ runtimes: { [t.runtime]: { models: list } } });
          }}
          className={`${field} flex-1`}
          aria-label={`${t.runtime} models`}
        />
      </label>
      {!t.installed && <p className="text-muted break-words">{t.detail}</p>}
    </div>
  );
}

// ---------- Routing ----------

function Routing({ state, save }: { state: RoutingState; save: Save }) {
  const [draft, setDraft] = useState<{ base: RoutingMatrix; matrix: RoutingMatrix } | null>(null);
  const [editing, setEditing] = useState<{ role: Role; risk: Risk | null } | null>(null);
  const matrix = draft?.matrix ?? state.matrix;
  const editMatrix = (next: RoutingMatrix) => setDraft({ base: draft?.base ?? state.matrix, matrix: next });
  const preview = useQuery({
    queryKey: ["routing-preview", draft?.matrix],
    enabled: draft !== null,
    queryFn: () => api<RoutingPreview>("POST", "/api/routing/preview", { matrix }),
  });
  const cells = draft ? preview.data?.cells : state.cells;
  // A draft may name an AI no saved cell does: its figures come with the preview.
  const performance = (draft ? preview.data?.performance : undefined) ?? state.performance;
  const names = new Map(state.catalogue.map((c) => [c.ai.id, c.ai]));
  const label = (id: string) => {
    const e = names.get(id);
    return e ? describeEntry(e) : id;
  };

  async function commit() {
    if (!draft) return;
    const patch = routingPatch(draft.base, draft.matrix);
    if (Object.keys(patch).length === 0) {
      setDraft(null);
      return;
    }
    const checked = preview.data ?? (await api<RoutingPreview>("POST", "/api/routing/preview", { matrix }));
    const warning = unusableWarning(checked.unusable);
    if (warning && !window.confirm(warning)) return;
    // A refused save keeps the draft, so nothing the user set is lost.
    if (await save({ routing: { matrix: patch } })) setDraft(null);
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm text-muted">
        Who plays each role at each card risk. A role takes the first AI of its chain that is usable; an empty
        cell uses the row default. Tap a cell to edit its chain.
      </p>
      {ROLES.map((role) => (
        <section key={role} className="min-w-0 rounded-xl border border-border p-2">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{ACTION_LABELS[role]}</h3>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-accent"
                checked={matrix[role].alternateFamily}
                onChange={() => editMatrix(toggleAlternation(matrix, role))}
              />
              Prefer another family than the author's
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {COLUMNS.map((risk) => (
              <CellButton
                key={risk ?? "default"}
                matrix={matrix}
                role={role}
                risk={risk}
                cell={findCell(cells, role, risk)}
                performance={performance}
                label={label}
                onOpen={() => setEditing({ role, risk })}
              />
            ))}
          </div>
        </section>
      ))}
      {draft && (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-xl bg-surface p-3">
          <span className="text-sm text-muted">Unsaved changes to the matrix.</span>
          <span className="flex-1" />
          <button type="button" onClick={() => setDraft(null)} className={small}>
            Discard
          </button>
          <button
            type="button"
            onClick={() => void commit()}
            className="rounded-lg bg-accent px-3 py-1 text-on-accent"
          >
            Save
          </button>
        </div>
      )}
      <WhoTakesThis label={label} />
      {editing && (
        <CellEditor
          matrix={matrix}
          role={editing.role}
          risk={editing.risk}
          cell={findCell(cells, editing.role, editing.risk)}
          performance={performance}
          catalogue={state.catalogue.map((c) => c.ai)}
          label={label}
          onChange={editMatrix}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function CellButton({
  matrix,
  role,
  risk,
  cell,
  performance,
  label,
  onOpen,
}: {
  matrix: RoutingMatrix;
  role: Role;
  risk: Risk | null;
  cell: CellResolution | undefined;
  performance: AiPerformance[] | undefined;
  label: (id: string) => string;
  onOpen: () => void;
}) {
  const { chain, source } = cellChain(matrix, role, risk);
  const rules = cellRules(cell);
  const inherited = risk !== null && source === "row";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Edit ${cellName(role, risk)}`}
      className={`flex min-w-0 flex-col items-start gap-1 rounded-lg border p-2 text-left text-sm hover:border-hover transition-colors ${
        inherited ? "border-dashed border-border" : "border-border"
      }`}
    >
      <span className="text-xs text-muted">{columnLabel(risk)}</span>
      <span className="flex min-w-0 flex-col gap-1">
        {chain.map((id, i) => (
          <span key={id} className="min-w-0 break-words">
            <span className={cell?.pick === id ? "font-semibold" : "text-muted"}>
              {i > 0 ? "→ " : ""}
              {label(id)}
            </span>
            <LinkFigures role={role} figures={linkFigures(performance, role, id)} />
          </span>
        ))}
      </span>
      {cell && cell.pick === null && <span className={chip}>no usable AI</span>}
      <span className="text-xs text-muted">{sourceLabel(risk, source)}</span>
      {rules.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {rules.map((r) => (
            <span key={r} className={chip}>
              {RULE_LABELS[r]}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

/** The sheet that edits one cell's chain: its order, its AIs, and whether it inherits the row default. */
function CellEditor({
  matrix,
  role,
  risk,
  cell,
  performance,
  catalogue,
  label,
  onChange,
  onClose,
}: {
  matrix: RoutingMatrix;
  role: Role;
  risk: Risk | null;
  cell: CellResolution | undefined;
  performance: AiPerformance[] | undefined;
  catalogue: AiEntry[];
  label: (id: string) => string;
  onChange: (m: RoutingMatrix) => void;
  onClose: () => void;
}) {
  const { chain, source } = cellChain(matrix, role, risk);
  const own = risk === null || source === "cell";
  const set = (next: string[] | null) => onChange(setCell(matrix, role, risk, next));
  const others = catalogue.filter((e) => !chain.includes(e.id));
  const [adding, setAdding] = useState("");
  const link = (id: string) => cell?.chain.find((l) => l.ai === id);
  return (
    <Modal title={cellName(role, risk)} onClose={onClose}>
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        <p className="text-muted">
          {sourceLabel(risk, source)}
          {!own && ": editing it sets this cell's own chain."}
        </p>
        <ol className="flex flex-col divide-y divide-border">
          {chain.map((id, i) => {
            const l = link(id);
            return (
              <li key={id} className="flex min-w-0 flex-col gap-1 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-5 text-muted">{i + 1}.</span>
                  <span className={l?.state === "picked" ? "font-semibold" : ""}>{label(id)}</span>
                  <span className="text-xs text-muted break-all">{id}</span>
                  {l && <span className="text-xs text-muted">{l.state}</span>}
                  <span className="flex-1" />
                  <button
                    type="button"
                    disabled={i === 0}
                    onClick={() => set(moveLink(chain, i, -1))}
                    className={small}
                  >
                    Up
                  </button>
                  <button
                    type="button"
                    disabled={i === chain.length - 1}
                    onClick={() => set(moveLink(chain, i, 1))}
                    className={small}
                  >
                    Down
                  </button>
                  <button
                    type="button"
                    disabled={risk === null && chain.length === 1}
                    onClick={() => set(chain.filter((x) => x !== id))}
                    className={small}
                  >
                    Remove
                  </button>
                </div>
                <div className="pl-7">
                  <LinkFigures role={role} figures={linkFigures(performance, role, id)} />
                </div>
                {l?.rules.map((r) => (
                  <p key={r.rule} className="pl-7 text-xs text-warning">
                    {RULE_LABELS[r.rule]}: {r.detail}
                  </p>
                ))}
              </li>
            );
          })}
        </ol>
        {others.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
              className={field}
              aria-label="AI to add to the chain"
            >
              <option value="">Add an AI…</option>
              {others.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.id} ({e.runtime} {describeEntry(e)})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={adding === ""}
              onClick={() => {
                set([...chain, adding]);
                setAdding("");
              }}
              className={small}
            >
              Add
            </button>
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          {risk !== null && source === "cell" && (
            <button type="button" onClick={() => set(null)} className={small}>
              Inherit the row default
            </button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="rounded-lg bg-accent px-3 py-1 text-on-accent">
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** 'Who takes this?': each role's chain for a card (or a risk), with the reason for every skipped link. */
function WhoTakesThis({ label }: { label: (id: string) => string }) {
  const [risk, setRisk] = useState<Risk>("medium");
  const [card, setCard] = useState("");
  const [answer, setAnswer] = useState<RoutingExplanation | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function ask() {
    const [project, id] = card.trim().split("/");
    const body = project && id ? { project, card: id } : { risk };
    try {
      setAnswer(await api<RoutingExplanation>("POST", "/api/routing/explain", body));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <section className="min-w-0 rounded-xl border border-border p-2">
      <h3 className="mb-2 font-semibold">Who takes this?</h3>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input
          value={card}
          onChange={(e) => setCard(e.target.value)}
          placeholder="project/CARD-1"
          className={`${field} w-40`}
          aria-label="Card"
        />
        <span className="text-muted">or</span>
        <select
          value={risk}
          onChange={(e) => setRisk(e.target.value as Risk)}
          className={field}
          aria-label="Risk"
        >
          {RISK_LEVELS.map((r) => (
            <option key={r} value={r}>
              {r} risk
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void ask()}
          className="text-link underline hover:text-hover transition-colors"
        >
          Show
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-warning">{error}</p>}
      {answer && (
        <ul className="mt-2 flex flex-col gap-2 text-sm">
          <li className="text-muted">At {answer.risk} risk:</li>
          {answer.roles.map((c) => (
            <li key={c.role} className="min-w-0">
              <span className="font-semibold">{ACTION_LABELS[c.role]}</span>{" "}
              <span className="text-muted">({sourceLabel(c.risk, c.source)})</span>
              <ul className="pl-4">
                {c.chain.map((l) => (
                  <li key={l.ai} className="break-words">
                    <span className={l.state === "picked" ? "font-semibold" : "text-muted"}>
                      {label(l.ai)} — {l.state}
                    </span>
                    {l.rules.length > 0 && (
                      <span className="text-warning"> ({l.rules.map((r) => r.detail).join("; ")})</span>
                    )}
                  </li>
                ))}
                {c.pick === null && <li className="text-warning">no usable AI</li>}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
