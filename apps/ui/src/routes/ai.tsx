import { type AddableAi, RoutingState } from "@boros/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SettingsAi } from "../components/SettingsAi";
import { overview, setupInfo } from "../lib/ai-overview";
import { api } from "../lib/api";
import { ACTION_LABELS } from "../lib/models";
import { addChoices, newAi } from "../lib/routing";
import { Leaf, useSettingsEditor } from "./settings";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The AI page opens with current routing and runtime setup. */
export function AiPage(): React.JSX.Element {
  const { q, error, save, reset } = useSettingsEditor();
  const data = q.data;
  const client = useQueryClient();
  const routing = useQuery({
    queryKey: ["routing"],
    queryFn: () => api<unknown>("GET", "/api/routing"),
    select: (value) => RoutingState.parse(value),
  });
  const state = routing.data;
  const ais = state?.catalogue.map((c) => c.ai) ?? [];
  const choices = addChoices(state?.addable ?? [], ais);
  const rows = overview({ cells: state?.cells ?? [] });
  async function confirmedSave(patch: unknown): Promise<boolean> {
    if (isRecord(patch) && isRecord(patch.runtimes)) {
      for (const [name, change] of Object.entries(patch.runtimes)) {
        if (
          isRecord(change) &&
          change.enabled === true &&
          !window.confirm(`Enable ${name} to run AI work on this Mac?`)
        )
          return false;
      }
    }
    return save(patch);
  }
  async function update(patch: unknown) {
    if (await confirmedSave(patch)) await client.invalidateQueries({ queryKey: ["routing"] });
  }
  const addModel = useMutation({
    scope: { id: "add-ai" },
    mutationFn: async (choice: AddableAi) => {
      // Read after the preceding add has settled, since settings replaces the whole catalogue.
      const latest = RoutingState.parse(await api<unknown>("GET", "/api/routing"));
      const current = latest.catalogue.map(({ ai }) => ai);
      const offer = addChoices(latest.addable, current).find(
        ({ runtime, model }) => runtime === choice.runtime && model === choice.model,
      );
      if (offer) await update({ ais: [...current, newAi(current, offer)] });
    },
  });
  return (
    <div className="mx-auto max-w-4xl p-4">
      <h1 className="mb-1 text-2xl font-semibold">AI</h1>
      <p className="mb-4 text-muted">
        The model is the AI that answers. The runtime is the program that runs it. Changes require Face ID and
        are saved in boros-settings.
      </p>
      {error && (
        <p className="sticky top-0 mb-3 rounded-lg bg-warning-soft px-3 py-2 text-warning">{error}</p>
      )}
      {routing.isPending && <p>Loading AI choices…</p>}
      {routing.isError && <p role="alert">Could not load AI choices.</p>}
      <section>
        <h2 className="mb-2 text-lg font-semibold">Who does the work?</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {rows.map((row) => (
            <article key={row.role + (row.risk ?? "")} className="rounded-2xl bg-surface p-4 break-words">
              <h3 className="font-semibold">
                {ACTION_LABELS[row.role]} · {row.risk ? `${row.risk} risk` : "default"}
              </h3>
              <p>{row.pick}</p>
              {row.fallbacks.length > 0 && <p>Next in order: {row.fallbacks.join(" → ")}</p>}
              {row.skips.map((message) => (
                <p className="text-muted" key={message}>
                  {message}
                </p>
              ))}
            </article>
          ))}
        </div>
      </section>
      <section className="my-5">
        <h2 className="mb-2 text-lg font-semibold">Runtime setup</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {state?.runtimes.map((tool) => {
            const info = setupInfo(tool);
            return (
              <article key={tool.runtime} className="rounded-2xl bg-surface p-4 break-words">
                <h3 className="font-semibold">
                  {tool.runtime} · {tool.enabled ? "on" : "off"}
                </h3>
                <p>{info.instruction}</p>
                <p className="text-muted">{info.quota === "unknown" ? "Quota is unknown." : info.quota}</p>
                {!tool.enabled && (
                  <button
                    type="button"
                    className="text-link underline"
                    onClick={() => void update({ runtimes: { [tool.runtime]: { enabled: true } } })}
                  >
                    Enable {tool.runtime}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      </section>
      <section className="mb-5">
        <h2 className="mb-2 text-lg font-semibold">Add AI</h2>
        <p className="mb-2 text-muted">Add a model to your list, then assign it to a role in Advanced.</p>
        {addModel.error && <p role="alert">Could not add AI. {addModel.error.message}</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {state && !choices.length && <p>No more models available from installed runtimes.</p>}
          {choices.map((choice) => (
            <button
              key={`${choice.runtime}/${choice.model}`}
              type="button"
              className="rounded-xl bg-surface p-3 text-link break-words"
              onClick={() => addModel.mutate(choice)}
            >
              Add {choice.model} via {choice.runtime}
            </button>
          ))}
        </div>
      </section>
      <details className="rounded-2xl bg-surface p-4">
        <summary className="cursor-pointer font-semibold mb-3">Advanced</summary>
        <SettingsAi save={confirmedSave} addModel={addModel.mutate} />
        {data && (
          <Leaf
            key={data.values.routing.cooldownMinutes}
            path={["routing", "cooldownMinutes"]}
            value={data.values.routing.cooldownMinutes}
            fallback={data.defaults.routing.cooldownMinutes}
            overridden={Object.hasOwn(data.overrides, "routing.cooldownMinutes")}
            onSave={(cooldownMinutes) => void save({ routing: { cooldownMinutes } })}
            onReset={() => void reset("routing.cooldownMinutes")}
          />
        )}
      </details>
    </div>
  );
}
