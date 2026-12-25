import type { Application } from "../ports.ts";

/** When the process dies around a call to the outside world: before it had any effect, or right after. */
export type Death = { readonly atCall: number; readonly moment: "before" | "after" };

/** Every moment at which a process may die in work that makes this many calls to the outside world. */
export function everyDeath(calls: number): Death[] {
  return Array.from({ length: calls }, (_, index) => index + 1).flatMap((atCall) => [
    { atCall, moment: "before" as const },
    { atCall, moment: "after" as const },
  ]);
}

/** A call to a port: the part of the application that holds the port, and the method that is called. */
type Call = {
  [Part in keyof Application]: `${Part}.${keyof Application[Part] & string}`;
}[keyof Application];

/**
 * The calls that are no moment of death, each with the reason. A call is counted unless it is
 * here: a method that a port gets tomorrow, and a port that the application gets, are died at with
 * nobody naming them.
 *
 * A call that only reads changes nothing. A process that dies before or after it leaves the same
 * world and the same store as one that dies at the call that comes next, so dying there proves
 * nothing that the next call does not.
 */
const NOT_COUNTED: ReadonlySet<string> = new Set<Call>([
  // Records all of a transaction or none of it, which the contract of the store holds it to. What it
  // leaves is where any process starts, and the call outside that follows is died at.
  "store.transaction",
  // Asks whether a run already started, and waits for one that did. The run goes on by itself.
  "runtime.resume",
  // Answers where the workspace of a stream is. A folder that was shelved comes back for it as it
  // was, which the application cannot tell from a folder that never left.
  "workspaces.locate",
  // Reads the files that a replanting left marked, in a folder that comes back the same way.
  "workspaces.marksLeft",
  // Answers which commit the last round of gates took.
  "workspaces.keptCandidate",
  // Compares two commits.
  "workspaces.changes",
  // Reads the lines that a candidate adds, between the same two commits as its patch.
  "workspaces.added",
  // Reads the files of a workspace into a text.
  "codeMap.describe",
  // Lists what goes on outside. Ending a piece of it is another call, and is counted.
  "underWay.list",
  // Lists what is asked. Saying there that a request was taken is another call, and is counted.
  "inbox.waiting",
  // Reads how much room the disk of the data folder has. Nothing is written for it.
  "disk.freeBytes",
  // why: a telling keeps what is wrong in one transaction of its own, all of it or nothing, and the next pass tells it again; held by "tells a trouble at once while it lives, which is no moment of death, and tells none once it is dead"
  "troubles.tell",
  // why: it only waits for the tellings to be kept, which go on by themselves whether or not anyone waits; held by "does not die at %s, which is no moment of death"
  "troubles.everyTellingKept",
]);

/**
 * The parts of an application that answer at once, from what the process holds in memory: the
 * time, a new id, a project. There is no wait in them for the process to die in.
 */
const WITHIN: ReadonlySet<string> = new Set<keyof Application>(["clock", "ids", "projects"]);

/**
 * The life of a process: what its calls go through, how many of them counted, the moment it died,
 * and the calls it had made that were still to end by then. With no death, it lives through
 * everything.
 */
function lifeUntil(death: Death | undefined) {
  let calls = 0;
  let dead = false;
  let announce: () => void = () => {};
  const died = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const never = new Promise<never>(() => {});
  /** Every call that was really made, as something that ends when the call does, well or not. */
  const made: Promise<unknown>[] = [];

  /** Makes a call for real, and keeps it among the ones that were made. */
  function make<Value>(real: () => Value): Value {
    const answer = real();
    const noMatterHow = () => {};
    made.push(Promise.resolve(answer).then(noMatterHow, noMatterHow));
    return answer;
  }

  /**
   * A call that is no moment of death: it happens while the process lives, and answers as the port
   * does, at once when the port answers at once.
   */
  function alive<Value>(real: () => Value): Value | Promise<never> {
    return dead ? never : make(real);
  }

  async function guarded<Value>(real: () => Promise<Value>): Promise<Value> {
    if (dead) return never;
    calls += 1;
    if (calls !== death?.atCall) return make(real);
    if (death.moment === "after")
      await make(real).then(
        () => {},
        () => {},
      );
    dead = true;
    announce();
    return never;
  }

  /** Answers when every call that was made so far has ended. A dead process makes no more. */
  async function atRest(): Promise<void> {
    await Promise.all(made);
  }

  return { alive, guarded, died, atRest, counted: () => calls };
}

type Life = ReturnType<typeof lifeUntil>;

/** A port whose every method goes through the life of a process, whatever the port and the method are. */
function mortalPort<Port extends object>(part: string, port: Port, life: Life): Port {
  return new Proxy(port, {
    get(target, name) {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") return member;
      const through = NOT_COUNTED.has(`${part}.${String(name)}`) ? life.alive : life.guarded;
      return (...given: unknown[]) => through(() => member.apply(target, given));
    },
  });
}

/** The same application, with every call to the outside world going through the life of a process. */
function livedBy<App extends Application>(app: App, life: Life): App {
  const outside = Object.entries(app)
    .filter(([part]) => !WITHIN.has(part))
    .map(([part, port]) => [part, mortalPort(part, port, life)]);
  return { ...app, ...Object.fromEntries(outside) };
}

/**
 * The same application, whose process "dies" at one call to the outside world: the call never
 * returns, exactly as when the process is killed while it waits. Nothing is thrown and nothing more
 * is written by the dead instance. `died` resolves at that moment, so a test can abandon the
 * instance and start another one over the same store and the same world.
 *
 * Every method of every port of the application is a call that counts, except the ones that
 * `NOT_COUNTED` names. Nothing here names a port or a method that counts.
 *
 * A dead process calls nothing more, counted or not, and records nothing more. Streams work at the
 * same time, and without this the dead instance would go on with the work of another stream, side
 * by side with the process that took its place.
 *
 * What it had already asked for when it died is another matter. The instance is not really dead,
 * and a call of another stream that was under way goes on to its end here, with every step that
 * the adapter takes for it. A process that is killed takes no step more: at most the one program it
 * had started ends by itself. So the moment that is simulated is the one where those calls took
 * effect and nobody was told, which exists, and not the one where they stopped halfway. `atRest`
 * answers when they have all ended, and a test waits for it before it starts the next process.
 * Without the wait the two would work in the same workspace at once, step by step, which no kill
 * leads to: the rest of a rebase of the dead instance, side by side with the rebase of the next.
 */
export function mortal<App extends Application>(
  app: App,
  death: Death,
): { app: App; died: Promise<void>; atRest: () => Promise<void> } {
  const life = lifeUntil(death);
  return { app: livedBy(app, life), died: life.died, atRest: life.atRest };
}

/**
 * How many calls to the outside world a piece of work makes when the process lives through it. A
 * test that dies at every call names that number, and this tells it when the work makes one more.
 */
export async function callsIn<App extends Application>(
  app: App,
  work: (app: App) => Promise<unknown>,
): Promise<number> {
  const life = lifeUntil(undefined);
  await work(livedBy(app, life));
  return life.counted();
}
