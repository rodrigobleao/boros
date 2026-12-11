import type { EventName, SafetyState, Settings } from "@boros/shared";
import type { BlockCause } from "../pipeline/recovery";
import { type BreakerEvent, Breakers } from "./breakers";
import { addRemoteGate, type RemoteGate } from "./gate";
import { KillSwitch, type KvStore } from "./kill-switch";

export interface SafetyDeps {
  kv: KvStore;
  now: () => Date;
  settings: () => Settings["safety"];
  /** Registered projects' slugs. */
  projects: () => string[];
  /** Cards running now. */
  running: () => Array<{ project: string; card: string }>;
  /** Abort a running card: its turn is interrupted and it goes back to Ready, keeping its branch and worktree. */
  abort: (project: string, card: string, reason: string) => void;
  /** Whether a project is eating now. */
  eating: (project: string) => boolean;
  /** Let a project eat again (its eat was on when its kill switch was engaged). */
  resumeEat: (project: string) => void;
  /** Record something in a project's digest. */
  record: (project: string, note: { ref: string; title: string; detail: string }) => void;
  notify: (event: EventName, title: string, body: string, url?: string) => void;
  /** The safety state changed: wake the scheduler and tell the clients. */
  changed: () => void;
}

/**
 * The kill switch and the circuit breakers (HEART-36): the brakes the user (kill switch) and boros itself (breakers)
 * put on the orchestrator. The global kill switch also gates every remote write (see gate.ts).
 */
export class Safety implements RemoteGate {
  readonly kill: KillSwitch;
  readonly breakers: Breakers;

  constructor(private readonly d: SafetyDeps) {
    this.kill = new KillSwitch(d.kv);
    this.breakers = new Breakers({
      kv: d.kv,
      now: d.now,
      settings: () => d.settings().breakers,
      event: (e) => this.breakerEvent(e),
    });
  }

  /** Gate the process's remote writes on this heart's global kill switch; returns what removes the gate. */
  gateRemoteWrites(): () => void {
    return addRemoteGate(this);
  }

  /** The global kill switch refuses every remote write. */
  remoteRefusal(_project: string | null): string | null {
    const g = this.kill.global();
    return g ? `since ${g.at}: ${g.reason}` : null;
  }

  /** Why the kill switch covers this project (null: the global chat), or null. */
  killReason(project: string | null): string | null {
    return this.kill.covers(project);
  }

  /** Why no new card of the project may start now (kill switch, breaker), or null. */
  startHold(project: string): string | null {
    const killed = this.kill.covers(project);
    if (killed) return killed;
    const breaker = this.breakers.hold(project);
    return breaker ? `circuit breaker: ${breaker}` : null;
  }

  /** Whether the project's eat waits rather than ending: its cards are only held, not finished. */
  holdsEat(project: string): boolean {
    return this.kill.covers(project) !== null || this.breakers.isOpen(project);
  }

  /** A card of the project starts now. */
  started(project: string, card: string): void {
    this.breakers.started(project, card);
  }

  ci(project: string, card: string, state: string): void {
    this.breakers.ci(project, card, state);
  }

  blocked(project: string, card: string, cause: BlockCause, stoppedAt: string): void {
    this.breakers.blocked(project, card, cause, stoppedAt);
  }

  merged(project: string, card: string): void {
    this.breakers.merged(project, card);
  }

  left(project: string, card: string): void {
    this.breakers.left(project, card);
  }

  /** Engage the kill switch of a project, or the global one; its running cards are aborted at once. */
  engage(project: string | null, reason: string): string {
    const at = this.d.now().toISOString();
    const covered = project ? [project] : this.d.projects();
    const eating = covered.filter((p) => this.d.eating(p));
    const what = project ? `for ${project}` : "globally";
    if (!this.kill.engage(project, { at, reason }, eating))
      return `The kill switch is already engaged ${what}.`;
    for (const p of covered)
      this.d.record(p, {
        ref: `kill:engaged:${project ?? "global"}:${at}`,
        title: `Kill switch engaged ${what}`,
        detail: `${reason}. Running cards were stopped and went back to Ready with their branches; no card starts${project ? "" : " and nothing is pushed, merged or written to GitHub"} until it is released.`,
      });
    const aborted = this.enforce();
    this.d.changed();
    return `Kill switch engaged ${what}: ${aborted.length > 0 ? `stopped ${aborted.join(", ")}` : "no card was running"}. Release it with \`boros revive${project ? ` ${project}` : ""}\`.`;
  }

  /** Release the kill switch of a project, or the global one: the next tick starts the aborted cards again. */
  release(project: string | null): string {
    const what = project ? `for ${project}` : "globally";
    const resumed = this.kill.release(project);
    if (resumed === false) return `The kill switch is not engaged ${what}.`;
    const at = this.d.now().toISOString();
    for (const p of project ? [project] : this.d.projects())
      this.d.record(p, {
        ref: `kill:released:${project ?? "global"}:${at}`,
        title: `Kill switch released ${what}`,
        detail: "Cards start again with the next tick, on their existing branches.",
      });
    for (const p of resumed) this.d.resumeEat(p);
    this.d.changed();
    return `Kill switch released ${what}: cards start again with the next tick.`;
  }

  /** Abort the running cards a kill switch covers; returns them (project/card). The tick calls it each time. */
  enforce(): string[] {
    const aborted: string[] = [];
    for (const { project, card } of this.d.running()) {
      const why = this.kill.covers(project);
      if (!why) continue;
      this.d.abort(project, card, why);
      aborted.push(`${project}/${card}`);
    }
    return aborted;
  }

  /** Close a project's breaker by hand. */
  closeBreaker(project: string): string {
    return this.breakers.close(project, "closed by hand")
      ? `The circuit breaker of ${project} is closed: its cards start again.`
      : `The circuit breaker of ${project} is not open.`;
  }

  view(): SafetyState {
    return {
      global: this.kill.global(),
      projects: this.d.projects().map((project) => ({
        project,
        kill: this.kill.project(project),
        breaker: this.breakers.view(project),
      })),
    };
  }

  private breakerEvent(e: BreakerEvent): void {
    if (e.kind === "opened") {
      this.d.record(e.project, {
        ref: `breaker:opened:${e.at}`,
        title: "Circuit breaker opened",
        detail: `${e.cause}. No new card starts until ${e.halfOpenAt}, when one card tries; running cards go on.`,
      });
      this.d.notify(
        "breaker.opened",
        `${e.project}: circuit breaker opened`,
        `${e.cause}. No new card starts until ${e.halfOpenAt}.`,
        `/p/${e.project}`,
      );
    } else if (e.kind === "half_open")
      this.d.record(e.project, {
        ref: `breaker:half_open:${e.at}`,
        title: "Circuit breaker half-open",
        detail: `${e.card} is the one card that tries: its merge closes the breaker, its failure opens it again.`,
      });
    else
      this.d.record(e.project, {
        ref: `breaker:closed:${e.at}`,
        title: "Circuit breaker closed",
        detail: `${e.why}. Cards start again.`,
      });
    this.d.changed();
  }
}
