/**
 * The remote write gate (HEART-36): every write that leaves the machine for GitHub or a git remote (push, pull
 * requests, merges, comments, issue writes, CI reruns) asks it first. A heart registers the gate of its kill switch;
 * while the global kill switch is engaged, the write is refused with KillSwitchEngaged and nothing is sent.
 *
 * Module-level because git pushes are made by `Git` objects built everywhere from a path alone: the gate is the one
 * place they all pass. Board status moves are not gated, so killed cards can go back to Ready (ADR 0068).
 */

/** A refused remote write: the message always starts with `kill switch engaged`. */
export class KillSwitchEngaged extends Error {
  override name = "KillSwitchEngaged";
}

/** What a heart registers: why a remote write about `project` (null: unknown, as for a push) is refused, or null. */
export interface RemoteGate {
  remoteRefusal(project: string | null): string | null;
}

/** Held weakly: a heart that is gone (tests build many) leaves nothing behind. */
const gates = new Set<WeakRef<RemoteGate>>();

/** Register a gate; returns what removes it. */
export function addRemoteGate(gate: RemoteGate): () => void {
  const ref = new WeakRef(gate);
  gates.add(ref);
  return () => {
    gates.delete(ref);
  };
}

/** Why a remote write is refused now, or null when every gate lets it through. */
export function remoteRefusal(what: string, project: string | null = null): string | null {
  for (const ref of gates) {
    const gate = ref.deref();
    if (!gate) {
      gates.delete(ref);
      continue;
    }
    const why = gate.remoteRefusal(project);
    if (why) return `kill switch engaged: ${what} refused (${why})`;
  }
  return null;
}

/** Throw KillSwitchEngaged when a gate refuses this remote write. */
export function assertRemoteWrite(what: string, project: string | null = null): void {
  const refused = remoteRefusal(what, project);
  if (refused) throw new KillSwitchEngaged(refused);
}
