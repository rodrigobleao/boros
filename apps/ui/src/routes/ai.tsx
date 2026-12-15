import type { Settings } from "@boros/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SettingsAi } from "../components/SettingsAi";
import { api } from "../lib/api";

/** The AI page (ADR 0091): the runtimes, the AIs, the routing matrix and 'Who takes this?' that Settings showed. */
export function AiPage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["settings"],
    queryFn: () => api<{ values: Settings }>("GET", "/api/settings"),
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
        {q.data && <CooldownField minutes={q.data.values.routing.cooldownMinutes} save={save} />}
      </section>
    </div>
  );
}

function CooldownField({ minutes, save }: { minutes: number; save: (patch: unknown) => Promise<boolean> }) {
  const [draft, setDraft] = useState(String(minutes));
  return (
    <label className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-4">
      <span className="w-52">Cooldown minutes</span>
      <input
        type="number"
        value={draft}
        step={1}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => Number(draft) !== minutes && void save({ routing: { cooldownMinutes: Number(draft) } })}
        className="w-28 rounded-lg border border-border bg-input px-2 py-1 text-right"
      />
    </label>
  );
}
