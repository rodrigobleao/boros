import { SettingsAi } from "../components/SettingsAi";
import { Leaf, useSettingsEditor } from "./settings";

/** The AI page (ADR 0091): the runtimes, the AIs, the routing matrix and 'Who takes this?' that Settings showed. */
export function AiPage(): React.JSX.Element {
  const { q, error, save, reset } = useSettingsEditor();
  const data = q.data;
  return (
    <div className="mx-auto max-w-4xl p-4">
      <h1 className="mb-1 text-2xl font-semibold">AI</h1>
      <p className="mb-4 text-muted">
        Tools: each AI runtime, whether it is installed, logged in and isolated, and the AIs it offers.
        Routing: who plays each role at each card risk, in order, and why a cell's first choice is passed
        over. Changes ask for Face ID and are saved to your boros-settings repository.
      </p>
      {error && (
        <p className="sticky top-0 mb-3 rounded-lg bg-warning-soft px-3 py-2 text-warning">{error}</p>
      )}
      <section className="rounded-2xl bg-surface p-4">
        <SettingsAi save={save} />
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
      </section>
    </div>
  );
}
