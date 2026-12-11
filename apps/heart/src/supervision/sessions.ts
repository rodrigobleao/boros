import type { AttemptState, SessionKind } from "@boros/shared";
import type { AgentEvent } from "../runtimes/types";
import type { TurnResult } from "../sessions/manager";
import type { StepJournal } from "./journal";
import { Supervisor, type Tick } from "./supervisor";
import type { ProcessTree, SupervisionSettings } from "./types";

/**
 * The sessions whose turns are supervised: the work of cards and the verdicts about it (HEART-122), and rescues
 * (HEART-123).
 */
export const SUPERVISED_KINDS: ReadonlySet<SessionKind> = new Set<SessionKind>([
  "fang",
  "chew",
  "judge",
  "rescue",
]);

/**
 * Whether a session's turns are supervised. A head session is when its chat is a card's chat: an interview
 * (HEART-123). Other head chats talk with the user turn by turn and stay unsupervised.
 */
export function isSupervised(kind: SessionKind, chatKind: string | null | undefined): boolean {
  return SUPERVISED_KINDS.has(kind) || (kind === "head" && chatKind === "card");
}

/** What a session waits for between its turns, as the heart reports it (HEART-123). */
export type SessionWait = "user" | "quota";

/** Why the supervision gave an attempt up: the turn ends with it, and the caller escalates. */
export interface Escalation {
  /** `attempt_cap`: it reached the attempt cap twice; `stalled`: it stalled or was lost past the ladder. */
  cause: "stalled" | "attempt_cap";
  reason: string;
}

/** What the supervision needs from the session it drives; the SessionManager implements it per turn. */
export interface TurnHost {
  readonly sessionId: string;
  /** What the supervised turn was sent: a session that cannot be resumed is told it again. */
  readonly prompt: string;
  /** Send the heart's message in the same session, unsupervised: the result of that turn. */
  send(text: string): Promise<TurnResult>;
  interrupt(): Promise<void>;
  /**
   * Start the session again in place, resuming its runtime session (same heart session id, same history). False when
   * it has no runtime session to resume.
   */
  resume(): boolean;
  /**
   * Start the session again in place without its runtime session, which the runtime refused to resume (FIX-202): same
   * heart session id, a new history. False when the session cannot be started again.
   */
  startFresh(): boolean;
  /** Give the attempt up: every turn still awaited resolves with the returned error result. */
  abandon(escalation: Escalation): TurnResult;
  /** Whether the session was lost with the session supervisor process: not an agent supervision can resume. */
  lostWithSupervisor(): boolean;
  /** A system line in the session's transcript. */
  note(text: string): void;
}

export interface SessionSupervisionDeps {
  processes: ProcessTree;
  journal: StepJournal;
  settings: () => SupervisionSettings;
  /** Epoch ms; injected so tests drive time. Defaults to the real clock. */
  clock?: () => number;
  /** How long between two samples of a running turn, ms; by default a quarter of the shortest limit, 10 ms to 30 s. */
  tickMs?: number;
  /** Before a wrap-up: keep the attempt's work (a fang's worktree on its branch). */
  checkpoint?: (sessionId: string) => Promise<void>;
  warn?: (message: string) => void;
}

const MINUTE = 60_000;
const TIMEOUT = Symbol("timeout");

/** The nudge a stalled agent gets in its own session. */
export function nudgeText(minutes: number): string {
  return `boros saw no progress from you for ${minutes} minutes and interrupted your turn. If a command hung (a watcher, a server, a prompt waiting for input), do not run it again that way. Continue from where you are, and finish with what your instructions ask for (a card's fang: the boros-report block; blocked with why, if you cannot go on).`;
}

/** The wrap-up brief an attempt gets at its cap. */
export function wrapUpText(minutes: number): string {
  return `You have worked ${minutes} minutes on this attempt, the most one attempt may take: boros kept your work and interrupted your turn. Wrap up now: finish the step you are on, do not start anything new, and end with what your instructions ask for (a card's fang: the boros-report block, blocked with the smaller cards it needs if the rest is out of reach).`;
}

/** What a resumed agent is told. */
export function resumedText(why: string): string {
  return `boros restarted your session: ${why}. Your history is kept. Check where your work stands, avoid what hung, and continue from there; finish with what your instructions ask for (a card's fang: the boros-report block).`;
}

/** What an agent started again without its history is told: why, and what it was working on. */
export function startedFreshText(why: string, prompt: string): string {
  return `boros restarted your session: ${why}. The runtime could not resume it, so you start without your earlier history. Your instructions still describe your task, and earlier work may be in your working folder: check where it stands (git status, git diff) before you continue. Finish with what your instructions ask for (a card's fang: the boros-report block). The message you were working on:\n\n${prompt}`;
}

/**
 * The supervision of agent sessions (HEART-122): it hears each supervised session's events and drives each of its
 * turns through the ladder of the HEART-107 core. A stalled agent is nudged in its same session; a stalled tool is
 * killed with its process tree; an agent stalled again after a nudge, or whose process exited, is killed and its
 * session resumed in place (started fresh when the runtime refuses the resume); an attempt at its cap is checkpointed and resumes with a wrap-up brief; anything past
 * that ends the turn with an escalation the caller acts on. Time between turns never counts.
 */
export class SessionSupervision {
  readonly supervisor: Supervisor;
  /** The attempt each session is in (session id -> attempt id). */
  private readonly attempts = new Map<string, string>();
  /** Sessions whose agent started a tool whose process was not found yet: the children it had before it. */
  private readonly pendingTool = new Map<string, Set<number>>();
  /** Sessions whose runtime waits on a used-up quota window. */
  private readonly quotaWaits = new Set<string>();
  /**
   * The agent's process each session reported, kept even before its first supervised turn: a runtime reports it when
   * it starts the agent, which may be as soon as the session starts.
   */
  private readonly agents = new Map<string, number>();
  private warned = false;

  constructor(private readonly d: SessionSupervisionDeps) {
    this.supervisor = new Supervisor({
      clock: () => this.now(),
      processes: d.processes,
      settings: d.settings,
      journal: d.journal,
    });
  }

  /** The attempt a session is in now; null when none of its turns ran under supervision yet. */
  attemptOf(sessionId: string): string | null {
    return this.attempts.get(sessionId) ?? null;
  }

  /** Hear one of a session's events. Sessions not under supervision are ignored. */
  event(sessionId: string, e: AgentEvent): void {
    if (e.type === "process") this.agents.set(sessionId, e.pid);
    const attempt = this.attempts.get(sessionId);
    if (!attempt) return;
    try {
      this.hear(sessionId, attempt, e);
    } catch (err) {
      this.problem(err);
    }
  }

  /**
   * The heart reports what the session waits for between turns (HEART-123): the user (an interview's question only
   * the user answers) or a used-up quota (an interview paused until its window resets). A wait never counts toward a
   * stall or the cap; the session's next turn ends it. Sessions with no attempt yet are ignored.
   */
  waiting(sessionId: string, wait: SessionWait): void {
    const attempt = this.attempts.get(sessionId);
    if (!attempt || !this.supervisor.has(attempt)) return;
    this.pendingTool.delete(sessionId);
    this.supervisor.activity(attempt, { kind: wait });
  }

  /** The state the session's attempt is in now (HEART-123); null when it has none. */
  state(sessionId: string): AttemptState | null {
    const attempt = this.attempts.get(sessionId);
    if (!attempt || !this.supervisor.has(attempt)) return null;
    try {
      return this.supervisor.observe(attempt).state;
    } catch (e) {
      this.problem(e);
      return null;
    }
  }

  /** The session ended: its attempt is no longer supervised. */
  ended(sessionId: string): void {
    const attempt = this.attempts.get(sessionId);
    this.attempts.delete(sessionId);
    this.pendingTool.delete(sessionId);
    this.quotaWaits.delete(sessionId);
    this.agents.delete(sessionId);
    if (attempt) this.supervisor.end(attempt);
  }

  /**
   * Drive one turn: wait for it while sampling it, and take the ladder's steps. Resolves with the turn's result, the
   * result of the turn a step sent in its place, or an error result carrying the escalation.
   */
  async turn(host: TurnHost, first: Promise<TurnResult>): Promise<TurnResult> {
    const id = host.sessionId;
    const attempt = this.begin(id);
    let current = first;
    /** What to send once the interrupted turn ends: a nudge or a wrap-up. */
    let followUp: string | null = null;
    /** Why the supervision restarted the session, while the turn it sent to the resumed one is awaited. */
    let resumedWhy: string | null = null;
    for (;;) {
      const every = this.every();
      // Limits off, or the session ended under it (cancelled, failed over): the turn is no longer supervised.
      if (every === null || !this.supervisor.has(attempt)) return this.finish(id, attempt, await current);
      const r = await this.race(current, every);
      if (r !== TIMEOUT) {
        // Nothing of the turn ran: the session starts again without its history, and is not an agent lost again.
        if (r.resumeRefused && resumedWhy !== null) {
          const fresh = this.startFresh(host, resumedWhy);
          if (!fresh)
            return this.escalate(host, {
              cause: "stalled",
              reason: `${resumedWhy}; its session could not be resumed or started again`,
            });
          resumedWhy = null;
          current = fresh;
          continue;
        }
        if (followUp !== null) {
          const text = followUp;
          followUp = null;
          // It answered just as it was interrupted: what it said stands.
          if (!r.isError) return this.finish(id, attempt, r);
          current = host.send(text);
          continue;
        }
        // A turn that failed because its agent's process exited: lost, and resumed in its own session.
        if (r.isError && !host.lostWithSupervisor() && this.lost(attempt)) {
          const tick = this.sample(attempt);
          if (tick?.decision.step === "kill-and-resume") {
            const why = "its agent's process exited in the middle of the turn";
            const resumed = this.resume(host, why);
            if (resumed) {
              resumedWhy = why;
              current = resumed;
              continue;
            }
          }
          if (tick?.decision.step === "escalate")
            return this.escalate(host, { cause: "stalled", reason: tick.decision.reason });
        }
        return this.finish(id, attempt, r);
      }
      // Read before the sample: a kill-and-resume step forgets the processes it acts on.
      const known = this.known(attempt);
      const tick = this.sample(attempt, id);
      if (!tick || tick.decision.step === null) continue;
      const { step, reason } = tick.decision;
      const s = this.d.settings();
      if (step === "nudge") {
        host.note(
          `No progress for ${s.stallMinutes} minutes: boros interrupts the turn and nudges the agent.`,
        );
        followUp = nudgeText(s.stallMinutes);
        await this.interrupt(host);
      } else if (step === "resume-with-wrap-up") {
        host.note(
          `The attempt reached its cap (${s.attemptCapMinutes} minutes): boros checkpoints it and asks it to wrap up.`,
        );
        await this.d
          .checkpoint?.(id)
          .catch((e: unknown) => host.note(`boros could not checkpoint the attempt: ${text(e)}`));
        followUp = wrapUpText(s.attemptCapMinutes);
        await this.interrupt(host);
      } else if (step === "kill-and-resume") {
        if (tick.observation.tool && known.tool !== null) {
          // The tool goes, with every process it started; its agent sees it fail and goes on in the same turn.
          this.kill(known.tool);
          // The step forgot the attempt's processes; its agent is still the same one.
          if (known.agent !== null) this.supervisor.agent(attempt, known.agent);
          host.note(
            `boros killed a tool that showed no CPU and no output for ${s.toolStallMinutes} minutes, with its processes; the agent goes on.`,
          );
          continue;
        }
        if (known.agent !== null) this.kill(known.agent);
        followUp = null;
        const why = `${reason}, so boros killed its agent`;
        const resumed = this.resume(host, why);
        if (!resumed)
          return this.escalate(host, {
            cause: "stalled",
            reason: `${reason}; its session could not be resumed`,
          });
        resumedWhy = why;
        current = resumed;
      } else {
        const cause = tick.observation.overCap ? "attempt_cap" : "stalled";
        if (known.agent !== null) this.kill(known.agent);
        return this.escalate(host, { cause, reason });
      }
    }
  }

  private begin(sessionId: string): string {
    let attempt = this.attempts.get(sessionId);
    if (!attempt) {
      attempt = `${sessionId}:${this.now()}`;
      this.attempts.set(sessionId, attempt);
      this.supervisor.start(attempt, { requireProcess: true });
      const agent = this.agents.get(sessionId);
      if (agent !== undefined) this.supervisor.agent(attempt, agent);
    }
    this.supervisor.activity(attempt, { kind: this.quotaWaits.has(sessionId) ? "quota" : "working" });
    return attempt;
  }

  /** The turn ended: the session waits for the heart, which never counts toward a stall or the cap. */
  private finish(sessionId: string, attempt: string, r: TurnResult): TurnResult {
    // Only the attempt this turn ran in: a session started again meanwhile has its own.
    if (this.attempts.get(sessionId) === attempt && this.supervisor.has(attempt)) {
      this.pendingTool.delete(sessionId);
      this.supervisor.activity(attempt, { kind: "user" });
    }
    return r;
  }

  private escalate(host: TurnHost, escalation: Escalation): TurnResult {
    host.note(`boros gave this attempt up: ${escalation.reason}.`);
    void this.interrupt(host);
    const result = host.abandon(escalation);
    // A next turn of the session is a new attempt.
    this.ended(host.sessionId);
    return result;
  }

  private resume(host: TurnHost, why: string): Promise<TurnResult> | null {
    this.forgetProcesses(host.sessionId);
    if (!host.resume()) return null;
    host.note(`boros restarted the session in place: ${why}.`);
    return host.send(resumedText(why));
  }

  private startFresh(host: TurnHost, why: string): Promise<TurnResult> | null {
    this.forgetProcesses(host.sessionId);
    if (!host.startFresh()) return null;
    host.note(`boros started the session fresh: the runtime refused to resume it.`);
    return host.send(startedFreshText(why, host.prompt));
  }

  /** The session's next agent is a new process, which it reports. */
  private forgetProcesses(sessionId: string): void {
    this.pendingTool.delete(sessionId);
    this.quotaWaits.delete(sessionId);
    this.agents.delete(sessionId);
  }

  private hear(sessionId: string, attempt: string, e: AgentEvent): void {
    const sup = this.supervisor;
    // The runtime's bookkeeping, not the agent's work: never progress, or a resumed session would look alive.
    if (e.type === "session") return;
    if (e.type === "process") {
      sup.agent(attempt, e.pid);
      return;
    }
    if (e.type === "tool_output") {
      sup.output(attempt, e.bytes);
      return;
    }
    if (e.type === "rate_limit") {
      // A runtime waiting on a used-up window emits nothing until it resets: that silence is not a stall.
      const waits = e.rejected || (e.utilization ?? 0) >= 1;
      if (waits && !this.quotaWaits.has(sessionId)) {
        this.quotaWaits.add(sessionId);
        sup.activity(attempt, { kind: "quota" });
        return;
      }
      if (!waits && this.quotaWaits.delete(sessionId)) sup.activity(attempt, { kind: "working" });
      sup.event(attempt);
      return;
    }
    if (this.quotaWaits.delete(sessionId)) sup.activity(attempt, { kind: "working" });
    if (e.type === "tool") {
      // Its process is looked for at the next sample: a child of the agent that was not there before.
      const agent = sup.processes(attempt).agent;
      const before = agent === null ? null : new Set(this.d.processes.children(agent).map((p) => p.pid));
      if (sup.processes(attempt).tool !== null) sup.activity(attempt, { kind: "working" });
      if (before) this.pendingTool.set(sessionId, before);
      sup.event(attempt);
      return;
    }
    if (e.type === "text" || e.type === "llm_call") {
      // The agent speaks again: whatever tool ran is over.
      this.pendingTool.delete(sessionId);
      if (sup.processes(attempt).tool !== null) sup.activity(attempt, { kind: "working" });
    }
    sup.event(attempt);
  }

  /** Sample the attempt, first finding the tool its agent started and forgetting a tool that ended. */
  private sample(attempt: string, sessionId?: string): Tick | null {
    try {
      if (sessionId !== undefined) this.findTool(sessionId, attempt);
      return this.supervisor.tick(attempt);
    } catch (e) {
      // The process table could not be read: no decision rests on a sample that did not happen.
      this.problem(e);
      return null;
    }
  }

  private findTool(sessionId: string, attempt: string): void {
    const sup = this.supervisor;
    const { agent, tool } = sup.processes(attempt);
    if (tool !== null && this.d.processes.read(tool) === null) {
      // The tool's process ended: the agent is back to its model.
      sup.activity(attempt, { kind: "model" });
    }
    const before = this.pendingTool.get(sessionId);
    if (!before || agent === null) return;
    const started = this.d.processes.children(agent).filter((p) => !before.has(p.pid));
    const newest = started.at(-1);
    if (!newest) return;
    this.pendingTool.delete(sessionId);
    sup.activity(attempt, { kind: "tool", pid: newest.pid });
  }

  private lost(attempt: string): boolean {
    try {
      return this.supervisor.has(attempt) && this.supervisor.agentLost(attempt);
    } catch (e) {
      this.problem(e);
      return false;
    }
  }

  private known(attempt: string): { agent: number | null; tool: number | null } {
    return this.supervisor.has(attempt) ? this.supervisor.processes(attempt) : { agent: null, tool: null };
  }

  private kill(pid: number): void {
    try {
      this.d.processes.kill(pid);
    } catch (e) {
      this.problem(e);
    }
  }

  private async interrupt(host: TurnHost): Promise<void> {
    await host.interrupt().catch((e: unknown) => host.note(`boros could not interrupt the turn: ${text(e)}`));
  }

  /** A quarter of the shortest limit, 10 ms to 30 s; null when every limit is off. */
  private every(): number | null {
    if (this.d.tickMs !== undefined) return this.d.tickMs;
    const s = this.d.settings();
    const limits = [s.stallMinutes, s.toolStallMinutes, s.attemptCapMinutes].filter((m) => m > 0);
    if (limits.length === 0) return null;
    return Math.max(10, Math.min((Math.min(...limits) * MINUTE) / 4, 30_000));
  }

  private async race(turn: Promise<TurnResult>, ms: number): Promise<TurnResult | typeof TIMEOUT> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        turn,
        new Promise<typeof TIMEOUT>((resolve) => {
          timer = setTimeout(() => resolve(TIMEOUT), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private now(): number {
    return (this.d.clock ?? Date.now)();
  }

  private problem(e: unknown): void {
    if (this.warned) return;
    this.warned = true;
    this.d.warn?.(`session supervision could not sample a turn (told once): ${text(e)}`);
  }
}

function text(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
