import { RUNTIMES, type RuntimeHealth, type RuntimeId, type Settings, TIERS } from "@boros/shared";
import type { RuntimeAdapter } from "./types";

type Probe = Pick<RuntimeHealth, "state" | "loggedIn" | "version" | "detail">;

/** Asks one tool how it is. A failing probe is an "unknown" tool with the reason, never a failed request. */
async function probe(adapter: RuntimeAdapter): Promise<Probe> {
  try {
    const status = await adapter.status();
    if (!status.installed)
      return { state: "not_installed", loggedIn: null, version: null, detail: status.detail };
    const loggedIn = (await adapter.loggedIn?.()) ?? null;
    const state = loggedIn === null ? "unknown" : loggedIn ? "ready" : "logged_out";
    return { state, loggedIn, version: status.version, detail: status.detail };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { state: "unknown", loggedIn: null, version: null, detail: `health check failed: ${why}` };
  }
}

/** Every tool that has an adapter, with what the Settings page shows of it. */
export async function runtimeHealth(
  adapters: Partial<Record<RuntimeId, RuntimeAdapter>>,
  runtimes: Settings["runtimes"],
  isolated: (runtime: RuntimeId) => boolean,
): Promise<RuntimeHealth[]> {
  const tools = RUNTIMES.flatMap((id) => {
    const adapter = adapters[id];
    return adapter ? [{ id, adapter }] : [];
  });
  return Promise.all(
    tools.map(async ({ id, adapter }) => {
      const config = runtimes[id];
      const configured = [...(config.models ?? []), ...TIERS.map((t) => config.tiers[t])];
      return {
        runtime: id,
        enabled: config.enabled,
        isolated: isolated(id),
        models: [...new Set([...(adapter.models ?? []), ...configured])],
        ...(await probe(adapter)),
      };
    }),
  );
}
