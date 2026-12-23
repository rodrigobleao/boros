import type { Inbox } from "../inbox.ts";
import type { AgentRuntime, CodeMap, GateRunner, Workspaces } from "../ports.ts";

type Ports = AgentRuntime & Workspaces & GateRunner & CodeMap;

/** When the process dies around a call to the outside world: before it had any effect, or right after. */
export type Death = { readonly atCall: number; readonly moment: "before" | "after" };

/** The life of a process that dies at one call: what its calls go through, and the moment it died. */
function lifeUntil(death: Death) {
  let calls = 0;
  let dead = false;
  let announce: () => void = () => {};
  const died = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const never = new Promise<never>(() => {});

  /** A call that changes nothing lasting: it happens while the process lives. */
  function alive<Value>(real: () => Promise<Value>): Promise<Value> {
    return dead ? never : real();
  }

  async function guarded<Value>(real: () => Promise<Value>): Promise<Value> {
    if (dead) return never;
    calls += 1;
    if (calls !== death.atCall) return real();
    if (death.moment === "after") await real();
    dead = true;
    announce();
    return never;
  }

  return { alive, guarded, died };
}

/**
 * Wraps the ports so that the process "dies" at one call: the call never returns, exactly as when
 * the process is killed while it waits. Nothing is thrown and nothing more is written by the dead
 * instance. `died` resolves at that moment, so a test can abandon the instance and start another
 * one over the same store and the same world.
 *
 * The calls that count are the ones that change the world: starting a run, the gates, the commit
 * and the trunk. Opening a workspace, taking the candidate of a round and asking whether a run
 * already happened change nothing that a repetition would not redo, so they are not counted. The
 * making of a map changes nothing either, and is counted all the same, so that a test can have the
 * process die there: it is the one call that reads a whole project, between making the workspace
 * ready and asking the planner. Only a project that asks for a map has that call, so the calls of
 * every other project count as before.
 *
 * A dead process calls nothing more, counted or not. Streams work at the same time, and without
 * this the dead instance would go on with the work of another stream, side by side with the
 * process that took its place. What it had already asked for when it died may still finish, as a
 * program that it started would.
 */
export function mortal(ports: Ports, death: Death): { ports: Ports; died: Promise<void> } {
  const { alive, guarded, died } = lifeUntil(death);
  return {
    died,
    ports: {
      resume: (run) => alive(() => ports.resume(run)),
      describe: (request) => guarded(() => ports.describe(request)),
      start: (request) => guarded(() => ports.start(request)),
      run: (request) => guarded(() => ports.run(request)),
      prepare: (project, stream) => alive(() => ports.prepare(project, stream)),
      reopen: (project, stream) => alive(() => ports.reopen(project, stream)),
      replant: (project, stream) => alive(() => ports.replant(project, stream)),
      locate: (project, stream) => alive(() => ports.locate(project, stream)),
      marksLeft: (project, stream) => alive(() => ports.marksLeft(project, stream)),
      candidate: (project, stream, round) => alive(() => ports.candidate(project, stream, round)),
      export: (project, stream, candidate) => alive(() => ports.export(project, stream, candidate)),
      offer: (project, stream, candidate) => alive(() => ports.offer(project, stream, candidate)),
      seal: (project, stream, label) => guarded(() => ports.seal(project, stream, label)),
      changes: (project, stream, head) => alive(() => ports.changes(project, stream, head)),
      integrate: (project, stream, verified) => guarded(() => ports.integrate(project, stream, verified)),
    },
  };
}

/**
 * The same for the place where work is asked. Reading what waits there changes nothing, so it is
 * not counted. Saying there that a request was taken does, and is the call that the process dies at.
 */
export function mortalInbox(inbox: Inbox, death: Death): { inbox: Inbox; died: Promise<void> } {
  const { alive, guarded, died } = lifeUntil(death);
  return {
    died,
    inbox: {
      waiting: (project) => alive(() => inbox.waiting(project)),
      acknowledge: (project, request) => guarded(() => inbox.acknowledge(project, request)),
    },
  };
}
