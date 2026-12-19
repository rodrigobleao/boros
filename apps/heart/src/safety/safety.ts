import type { Card, EventName, Project, SafetyState, Settings } from "@boros/shared";
import { type CiVerdict, onlyKnownFlaky } from "../ci/classify";
import type { BlockCause } from "../pipeline/recovery";
import {
  type BreakerEvent,
  type BreakerSettings,
  Breakers,
  type HeldCard,
  type TrialEnd,
  type TrialFate,
} from "./breakers";
import { addRemoteGate, type RemoteGate } from "./gate";
import { KillSwitch, type KvStore } from "./kill-switch";

export interface SafetyDeps {
  kv: KvStore;
  now: () => Date;
  settings: () => Omit<Settings["safety"], "breakers"> & { breakers: BreakerSettings };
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
  /** Whether a test of a repository is known flaky or quarantined (FIX-139); absent: none is. */
  knownFlaky?: (project: string, repo: string, test: string) => boolean;
  /** What became of a half-open try's card (boros#1428); absent: breakers never reconcile their try. */
  trialFate?: (project: string, card: string) => TrialFate;
  /**
   * Whether the project's main is red now: an open incident, never an infrastructure failure on main (boros#1451). A
   * breaker a red main opened closes once it is false; absent: such a breaker waits for its half-open try.
   */
  mainRed?: (project: string) => boolean;
  /**
   * Told a breaker reconcile that failed (boros#1428), with where; absent: the failure is thrown, once the kill switch
   * has aborted what it covers.
   */
  problem?: (e: unknown, where: string) => void;
  /**
   * Runs a breaker reconcile in one transaction (boros#1428), so the breaker's new state and its digest note commit
   * together: a note that fails leaves the breaker as it was, for the retry. Absent: no transaction.
   */
  atomic?: <T>(fn: () => T) => T;
}

/** What reads a card's CI verdict: the runner's CI gate (FIX-97). */
export interface VerdictReader {
  inspectCard(project: Project, card: Card, branch: string): Promise<CiVerdict>;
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
      ...(d.trialFate ? { trialFate: d.trialFate } : {}),
      ...(d.mainRed ? { mainRed: d.mainRed } : {}),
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

  /**
   * Why this Ready card of the project may not start now (kill switch, breaker), or null (FIX-249): a diagnosed open
   * breaker holds only the cards whose write scope can touch the failing area; half-open, only its one try starts.
   * `ready`: the project's Ready cards, among which the try is chosen.
   */
  cardHold(project: string, card: HeldCard, ready: readonly HeldCard[]): string | null {
    const killed = this.kill.covers(project);
    if (killed) return killed;
    const breaker = this.breakers.holdCard(project, card, ready);
    return breaker ? `circuit breaker: ${breaker}` : null;
  }

  /** Whether the project's eat waits rather than ending: its cards are only held, not finished. */
  holdsEat(project: string): boolean {
    return this.kill.covers(project) !== null || this.breakers.isOpen(project);
  }

  /** A card of the project starts now; `ready`: the project's Ready cards, for the half-open try (FIX-249). */
  started(project: string, card: string, held?: HeldCard, ready: readonly HeldCard[] = []): void {
    this.breakers.started(project, card, held, ready);
  }

  /** CI finished on a card's branch: green ends the card's own failures; red counts only through verdict(). */
  ci(project: string, card: string, state: string): void {
    if (state === "success") this.breakers.passed(project, card);
  }

  /**
   * The classifier's verdict on a card's red CI (FIX-248): only a code failure counts, and not one made only of known
   * flaky or quarantined tests. Cancelled or superseded runs and infrastructure are `infrastructure`, never counted.
   */
  verdict(
    project: string,
    card: Pick<Card, "id" | "repo"> & Partial<Pick<Card, "writeScope">>,
    verdict: CiVerdict,
  ): void {
    if (verdict.kind === "success") {
      this.breakers.passed(project, card.id);
      return;
    }
    if (verdict.kind !== "code") return;
    const known = this.d.knownFlaky;
    if (known && onlyKnownFlaky(verdict, (test) => known(project, card.repo, test))) return;
    this.breakers.codeFailure(project, card.id, {
      tests: verdict.named === "jobs" ? [] : verdict.failing,
      repo: card.repo,
      ...(card.writeScope ? { scope: card.writeScope } : {}),
    });
  }

  /** The project's main is red: its breaker opens (FIX-248), its critical fix being the half-open try. */
  mainRed(project: string, why: string): void {
    this.breakers.mainRed(project, why);
  }

  /**
   * The same CI gate, telling this safety each verdict it reads: every red CI a card's run judges is classified there
   * once, so the breaker counts on the same verdict the runner acts on, without reading GitHub again.
   */
  countingVerdicts<G extends VerdictReader>(gate: G): G {
    const inspectCard = async (project: Project, card: Card, branch: string): Promise<CiVerdict> => {
      const v = await gate.inspectCard(project, card, branch);
      this.verdict(project.slug, card, v);
      return v;
    };
    return new Proxy(gate, {
      get(target, prop) {
        if (prop === "inspectCard") return inspectCard;
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  blocked(project: string, card: string, cause: BlockCause): void {
    this.breakers.blocked(project, card, cause);
  }

  merged(project: string, card: string): void {
    this.breakers.merged(project, card);
  }

  left(project: string, card: string): void {
    this.breakers.left(project, card);
  }

  /**
   * A card ended as `fate` (boros#1428): if it was the half-open try, done closes the breaker (also after a cancel freed
   * it), blocked opens it again, any other end frees it.
   */
  ended(project: string, card: string, fate: TrialEnd): void {
    this.breakers.ended(project, card, fate);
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

  /**
   * Abort the running cards a kill switch covers; returns them (project/card). The tick calls it each time, so it also
   * reconciles each breaker's half-open try with its card (boros#1428): a missed event never leaves a finished try. The
   * kill switch comes first, and each project's reconcile on its own: a failing one (an unreadable cached card) stops
   * neither an abort nor another project's reconcile.
   */
  enforce(): string[] {
    const aborted: string[] = [];
    for (const { project, card } of this.d.running()) {
      const why = this.kill.covers(project);
      if (!why) continue;
      this.d.abort(project, card, why);
      aborted.push(`${project}/${card}`);
    }
    const failed: Error[] = [];
    for (const project of this.d.projects()) {
      try {
        this.reconcile(project);
      } catch (e) {
        const where = `reconciling the circuit breaker of ${project}`;
        if (this.d.problem) this.d.problem(e, where);
        else failed.push(new Error(`${where}: ${e instanceof Error ? e.message : String(e)}`, { cause: e }));
      }
    }
    if (failed.length > 0) throw new AggregateError(failed, failed.map((e) => e.message).join("; "));
    return aborted;
  }

  /**
   * Settle a project's half-open try from what its card is now (boros#1428), in one transaction with its digest note:
   * the tick runs it for every project, the event log's consumer on each card's end.
   */
  reconcile(project: string): void {
    const atomic = this.d.atomic ?? (<T>(fn: () => T): T => fn());
    atomic(() => this.breakers.reconcile(project));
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
      const diagnosing = this.breakers.dueDiagnosis(e.project) ? " boros diagnoses it now." : "";
      this.d.notify(
        "breaker.opened",
        `${e.project}: circuit breaker opened`,
        `${e.cause}. No new card starts until ${e.halfOpenAt}.${diagnosing}`,
        `/p/${e.project}`,
      );
    } else if (e.kind === "diagnosed") {
      // The diagnosis and its action come first: a notification body is cut at 300 characters.
      this.d.notify(
        "breaker.opened",
        `${e.project}: circuit breaker diagnosed`,
        `${e.diagnosis.summary}. ${e.diagnosis.action}.`,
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
