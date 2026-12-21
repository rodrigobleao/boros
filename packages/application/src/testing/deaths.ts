import type { AgentRuntime, GateRunner, Workspaces } from "../ports.ts";

type Ports = AgentRuntime & Workspaces & GateRunner;

/** When the process dies around a call to the outside world: before it had any effect, or right after. */
export type Death = { readonly atCall: number; readonly moment: "before" | "after" };

/**
 * Wraps the ports so that the process "dies" at one call: the call never returns, exactly as when
 * the process is killed while it waits. Nothing is thrown and nothing more is written by the dead
 * instance. `died` resolves at that moment, so a test can abandon the instance and start another
 * one over the same store and the same world.
 *
 * The calls that count are the ones that change the world: starting a run, the gates, the commit
 * and the trunk. Opening a workspace and asking whether a run already happened change nothing that
 * a repetition would not redo, so they pass through.
 */
export function mortal(ports: Ports, death: Death): { ports: Ports; died: Promise<void> } {
  let calls = 0;
  let announce: () => void = () => {};
  const died = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const never = new Promise<never>(() => {});

  async function guarded<Value>(real: () => Promise<Value>): Promise<Value> {
    calls += 1;
    if (calls !== death.atCall) return real();
    if (death.moment === "after") await real();
    announce();
    return never;
  }

  return {
    died,
    ports: {
      resume: (run) => ports.resume(run),
      start: (request) => guarded(() => ports.start(request)),
      run: (request) => guarded(() => ports.run(request)),
      prepare: (project, stream) => ports.prepare(project, stream),
      reopen: (project, stream) => ports.reopen(project, stream),
      locate: (project, stream) => ports.locate(project, stream),
      seal: (project, stream, label) => guarded(() => ports.seal(project, stream, label)),
      changes: (project, stream, head) => ports.changes(project, stream, head),
      integrate: (project, stream, verified) => guarded(() => ports.integrate(project, stream, verified)),
    },
  };
}
