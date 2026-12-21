import type { RuntimeId, SessionInfo } from "@boros/shared";
import { z } from "zod";
import { refusedWindows } from "../events/feast";
import type { Refuse } from "../events/system";
import { eatLockedReason } from "../feast/economy";
import { type QuotaWindow, readerFailures, windowText } from "../feast/usage";
import type { Heart } from "../heart";
import type { PauseMatch, QuotaPause } from "../interviews/queue";
import type { RuntimeAdapter } from "../runtimes/types";
import type { SessionManager } from "../sessions/manager";
import type { ResearchRun } from "./support";

/** kv key prefix of a head chat's message waiting for quota (FIX-242). */
const HEAD_PAUSE = "head-quota:";
/** The tick's quota read round that is still running in the background, per heart. */
const backgroundReads = new WeakMap<Heart, Promise<void>>();
const StoredHeadPause = z.object({
  runtime: z.string(),
  window: z.enum(["session", "weekly"]),
  retryAt: z.string(),
  since: z.string(),
  message: z.string(),
});

/** Research sessions and waits for a runtime's quota, and waking what waited. */
export class HeartQuota {
  // ---------- quota pauses (principle 5: resume by itself as soon as it can) ----------

  /**
   * The sessions the research runs on. A refusal for quota is waited out here, like a card's or an interview's pause,
   * so the decision service only ever sees turns the runtime accepted.
   */
  researchSessions(this: Heart): Pick<SessionManager, "start" | "send" | "end"> {
    return {
      start: (spec) => {
        const info = this.sessions.start(spec);
        this.researches.set(info.id, {
          project: info.project ?? "",
          cardId: spec.cardId ?? null,
          cancelled: false,
          abandoned: false,
          pause: null,
        });
        return info;
      },
      send: (sessionId, text, from) => this.researchTurn(sessionId, text, from),
      end: (sessionId) => {
        const abandoned = this.researches.get(sessionId)?.abandoned;
        this.researches.delete(sessionId);
        this.sessions.end(sessionId);
        // The service ends its session before it records: throwing here keeps a cancelled card free of a decision
        // that nothing was researched for.
        if (abandoned) throw new Error("its card was cancelled while the research waited for quota");
      },
    };
  }

  /**
   * One turn of a research session. While the runtime refuses it for quota, wait for the window to reset or the next
   * try (`feast.quotaRetryMinutes`), whichever comes first, then send the same message again; a reset seen in a
   * provider reading or the user's resume wakes it sooner, and cancelling its card ends it.
   */
  async researchTurn(
    this: Heart,
    sessionId: string,
    text: string,
    from: Parameters<SessionManager["send"]>[2],
  ): ReturnType<SessionManager["send"]> {
    const run = this.researches.get(sessionId);
    const unanswered = { text: "", isError: true, costUsd: 0, tokens: 0 };
    if (run?.abandoned) return unanswered;
    // The refusal the turn waits on: the last one, with the runtime that gave it.
    let paused: { runtime: RuntimeId | null; window: QuotaWindow; since: Date } | null = null;
    let since: Date | null = null;
    for (;;) {
      const turn = await this.sessions.send(sessionId, text, from);
      if (!run) return turn;
      const runtime = this.sessions.get(sessionId)?.runtime ?? null;
      if (!turn.quota) {
        if (paused && !turn.isError) {
          this.tellResearch(run, "Resumed: the runtime accepts work again.");
          // The window is the refusal's only while the runtime that refused is the one that answered.
          if (runtime)
            this.quotaRestored(runtime, runtime === paused.runtime ? paused.window : null, paused.since);
        }
        return turn;
      }
      if (!run.cancelled) {
        const first = paused === null;
        since ??= this.now();
        paused = { runtime, window: turn.quota.window, since };
        await this.waitForResearchQuota(run, runtime, turn.quota, first);
      }
      if (run.cancelled) {
        run.abandoned = true;
        return { ...unanswered, tokens: turn.tokens };
      }
    }
  }

  /** Only the first pause of a refusal is told to the user. */
  async waitForResearchQuota(
    this: Heart,
    run: ResearchRun,
    runtime: RuntimeId | null,
    quota: { window: QuotaWindow; resetsAt: string | null },
    first: boolean,
  ): Promise<void> {
    const now = this.now().getTime();
    const minutes = this.d.settings.get().feast.quotaRetryMinutes;
    const resets = quota.resetsAt ? Date.parse(quota.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - now) + (this.d.quotaMarginMs ?? 60_000)
      : minutes * 60_000;
    if (first) {
      const at = new Date(now + untilReset).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
      });
      const what = run.cardId ?? "An interview's research";
      const why = `The runtime's ${quota.window} quota is used up.`;
      const then = `continues by itself at ${at}; boros tries again every ${minutes} minutes in case it resets early.`;
      this.notify(
        "card.handoff",
        `${what} paused until ${at}`,
        `${why} The research ${then}`,
        run.cardId ? `/p/${run.project}/board` : `/p/${run.project}`,
      );
      this.tellResearch(run, `Paused: the runtime's ${quota.window} quota is used up. The research ${then}`);
    }
    await new Promise<void>((resolve) => {
      // Unreferenced: a waiting research never keeps a stopping heart alive.
      const timer = setTimeout(resolve, Math.min(untilReset, minutes * 60_000));
      timer.unref();
      run.pause = {
        runtime,
        window: quota.window,
        wake: () => {
          clearTimeout(timer);
          resolve();
        },
      };
    });
    run.pause = null;
  }

  /** A card's research is told in its fang's chat. */
  tellResearch(this: Heart, run: ResearchRun, text: string): void {
    const fang = run.cardId ? this.runner.fangOf(run.project, run.cardId) : null;
    if (fang) this.sessionMessage(run.project, fang, text);
  }

  /** End matching research pauses now; returns their cards (or "interview"). */
  wakeResearch(this: Heart, match: PauseMatch): string[] {
    const woken: string[] = [];
    for (const { project, cardId, pause } of this.researches.values()) {
      if (!pause) continue;
      const hit =
        "project" in match
          ? project === match.project
          : pause.runtime === match.runtime && pause.window === match.window;
      if (!hit) continue;
      pause.wake();
      woken.push(cardId ?? "interview");
    }
    return woken;
  }

  cancelResearch(this: Heart, project: string, cardId: string): void {
    for (const run of this.researches.values()) {
      if (run.project !== project || run.cardId !== cardId) continue;
      run.cancelled = true;
      run.pause?.wake();
    }
  }

  /** A provider reading showed that a window of `runtime` reset: its paused cards and paused eats resume. */
  quotaReset(this: Heart, runtime: RuntimeId, window: QuotaWindow): void {
    // Stored wake-ups become due at once: parked cards start on the next tick.
    if (this.runner.wakeQuota({ runtime, window }).length > 0) this.tickSoon();
    this.wakeResearch({ runtime, window });
    this.wakeJudges({ runtime, window });
    this.wakeInterviews({ runtime, window });
    this.wakeHeads({ runtime, window });
    const why = `The ${window === "weekly" ? "weekly" : "session"} window of ${runtime} reset`;
    const projects = this.projects.list().map((p) => p.slug);
    if (this.economy.resumeAll(projects, runtime, window, why).length > 0) this.tickSoon();
  }

  /**
   * Work paused for quota had a turn accepted again by `runtime`: the provider has room, whatever the last reading
   * said. `window` is the one the work waited on, or null when it waited on another runtime's refusal (a fallback
   * answered it). The turn proves room on every window of the runtime, so each one the event log still holds as
   * refused ends with it (boros#1600): the caller's window may come from an older refusal, or from none of this
   * runtime's. Everything else waiting on those windows resumes, and a reading older than the pause stops counting.
   */
  quotaRestored(this: Heart, runtime: RuntimeId, window: QuotaWindow | null, since: Date): void {
    const windows = new Set<QuotaWindow>(refusedWindows(this.d.db, runtime));
    if (window) windows.add(window);
    const why = `${runtime} accepts work again`;
    const projects = this.projects.list().map((p) => p.slug);
    for (const w of windows) {
      const match = { runtime, window: w };
      this.usage.restored(runtime, w, since);
      if (this.runner.wakeQuota(match).length > 0) this.tickSoon();
      this.wakeResearch(match);
      this.wakeJudges(match);
      this.wakeInterviews(match);
      this.wakeHeads(match);
      if (this.economy.resumeAll(projects, runtime, w, why).length > 0) this.tickSoon();
    }
  }

  /**
   * A runtime's plan or limits changed (the user changed the plan in Settings, or its readings contradicted the
   * stored ones): its readings were cleared, and every project's digest notes it once.
   */
  limitsChanged(this: Heart, runtime: RuntimeId, why: string): void {
    const at = this.now().toISOString();
    for (const p of this.projects.list())
      this.digest.recordNote(p.slug, {
        ref: `quota-limits:${runtime}:${at}`,
        title: `${runtime}: plan or limits changed`,
        detail: `boros saw that ${why} (${at}). Its quota readings were cleared; the next reading tells.`,
      });
  }

  /**
   * Read the quota of every runtime that has a read-only reader (ADR 0055). At boot read all of them. Later, refresh
   * readings older than `feast.quotaReadMaxAgeMinutes` of the runtimes cards run on (boros#1300), and of every runtime
   * while an eat or a card is paused for quota; and read every enabled runtime one of whose windows expired since its
   * reader last ran, whether or not anything runs on it (boros#1349). Never starts a model turn; a read that does not
   * answer within `feast.quotaReadTimeoutSeconds` is abandoned, failures are logged once per cause and kept for the
   * economy view and the status. The boot read is awaited; the tick's read runs in the background (one round at a
   * time), so the tick never waits for a reader.
   */
  async readQuotas(this: Heart, boot: boolean): Promise<void> {
    const waiting = new Set(this.wakeups.pending().map((w) => w.runtime));
    const paused =
      !boot &&
      this.projects.list().some((p) => {
        const e = this.economy.eatState(p.slug);
        return e.state === "paused" && e.reason === "usage";
      });
    const working = new Set<string>();
    for (const id of this.sessions.liveIds()) {
      const info = this.sessions.get(id);
      if (info?.cardId) working.add(info.runtime);
    }
    const enabled = this.d.settings.get().runtimes;
    const expired = (runtime: RuntimeId) =>
      enabled[runtime]?.enabled !== false && this.usage.expiredSinceRead(runtime);
    const reads = (Object.entries(this.d.adapters) as Array<[RuntimeId, RuntimeAdapter]>)
      .filter(
        ([runtime]) => boot || paused || waiting.has(runtime) || working.has(runtime) || expired(runtime),
      )
      .map(([runtime]) => this.readQuotaOf(runtime, !boot));
    if (boot) {
      await Promise.all(reads);
      return;
    }
    // Later reads can spawn a process and last up to the timeout: the tick never waits for them, and a new round
    // starts only once the previous one is over. Reads that were started above run on in the background.
    if (backgroundReads.has(this)) return;
    const round = Promise.all(reads)
      .then(() => undefined)
      .catch((e: unknown) => this.problem(e, "quota reader"))
      .finally(() => {
        backgroundReads.delete(this);
      });
    backgroundReads.set(this, round);
  }

  /**
   * Before a card or its review starts (boros#1300): every enabled runtime with a reader, so every runtime routing may
   * choose for the card's fang, its review or a fallback, whether or not anything runs on it, is read first when its
   * reading is unknown, older than `feast.quotaReadMaxAgeMinutes` or expired since its last read (boros#1349), so the
   * start is planned on a current reading. No model call; a read that fails or does not answer in time leaves the
   * start to go on with what was known.
   */
  async readQuotasBeforeStart(this: Heart): Promise<void> {
    const enabled = this.d.settings.get().runtimes;
    const reads = (Object.keys(this.d.adapters) as RuntimeId[])
      .filter((runtime) => enabled[runtime]?.enabled !== false)
      .map((runtime) => this.readQuotaOf(runtime, true));
    await Promise.all(reads);
  }

  /** One runtime's read-only quota read, if it has a reader; `aged`: only when its reading is past the max age. */
  async readQuotaOf(this: Heart, runtime: RuntimeId, aged: boolean): Promise<void> {
    const adapter = this.d.adapters[runtime];
    const reader = adapter?.readQuota?.bind(adapter);
    if (!reader) return;
    const feast = this.d.settings.get().feast;
    await this.usage
      .refresh(
        runtime,
        reader,
        (m) => this.d.log?.warn(m),
        aged ? feast.quotaReadMaxAgeMinutes * 60_000 : undefined,
        feast.quotaReadTimeoutSeconds * 1000,
      )
      .catch((e: unknown) => this.problem(e, "quota reader"));
  }

  /**
   * Quota windows whose last reading expired with no new one: their use is unknown since then, and boros plans on
   * them with its conservative defaults. One line per runtime, for the status and the head's status file.
   */
  staleQuota(this: Heart): string[] {
    const stale = this.usage
      .all()
      .filter((u) => u.session.unknownSince || u.weekly.unknownSince)
      .map(
        (u) =>
          `Quota: ${u.runtime} session ${windowText(u.session)}, weekly ${windowText(u.weekly)} (no reading since; boros plans on it conservatively).`,
      );
    // A reader that keeps failing is shown, never only logged (boros#1349).
    const failed = readerFailures(this.d.db).map((f) => {
      // When a window was really read: the snapshot's own time also moves when a reset clears a window's use.
      const read = this.usage.lastReadingAt(f.runtime);
      const kept = read === null ? "no reading" : `the reading of ${read}`;
      return `Quota: the ${f.runtime} quota reader failed at ${f.at}: ${f.cause} (boros keeps ${kept}).`;
    });
    return [...stale, ...failed];
  }

  /**
   * A head chat's message the runtime refused for quota (FIX-242): kept in the state database until the window
   * resets or the next try (`feast.quotaRetryMinutes`), then sent again by the heart. A project's head chats and the
   * global head (boros#1285): an interview of lick all has its own pause. False for any other session.
   *
   * A message already waiting stays: only its own answer ends the pause (`answeredHead`). A refused turn of the
   * heart's (a brief, command results) never takes its place, and a further message of the user waits with it.
   */
  pauseHead(
    this: Heart,
    info: SessionInfo,
    refusal: { runtime: string; window: QuotaWindow; resetsAt: string | null },
    message: string,
    previous?: QuotaPause | null,
    /** The refused turn: who sent it, and whether it was the heart sending the waiting message again. */
    turn: { from: "user" | "heart"; resuming: boolean } = { from: "user", resuming: false },
  ): boolean {
    if (info.kind !== "head" && info.kind !== "global") return false;
    const now = this.now().getTime();
    const minutes = this.d.settings.get().feast.quotaRetryMinutes;
    const resets = refusal.resetsAt ? Date.parse(refusal.resetsAt) : Number.NaN;
    const untilReset = Number.isFinite(resets)
      ? Math.max(0, resets - now) + (this.d.quotaMarginMs ?? 60_000)
      : minutes * 60_000;
    const waiting = this.headPause(info.id);
    const kept = !waiting
      ? message
      : turn.from === "user" && !turn.resuming
        ? `${waiting.message}\n\n${message}`
        : waiting.message;
    const pause: QuotaPause = {
      runtime: refusal.runtime,
      window: refusal.window,
      retryAt: new Date(now + Math.min(untilReset, minutes * 60_000)).toISOString(),
      since: waiting?.since ?? previous?.since ?? new Date(now).toISOString(),
      message: kept,
    };
    this.d.db.kvSet(`${HEAD_PAUSE}${info.id}`, JSON.stringify(pause));
    // In the Boros Head chat the pause is its narration only, from the quota.refused event (boros#314, boros#1600).
    // A free or a card chat (ADR 0027) is still told when its own message is sent again.
    if (!waiting && !previous && info.id !== this.borosHeadId(info.project)) {
      // The reset itself, as the provider named it: the margin boros waits after it is its own.
      const at = new Date(
        Number.isFinite(resets) ? Math.max(resets, now) : now + untilReset,
      ).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      this.sessionMessage(
        info.project,
        info.id,
        `Paused: the runtime's ${refusal.window} quota is used up. boros sends your message again by itself at ${at}; it tries again every ${minutes} minutes in case it resets early.`,
      );
    }
    return true;
  }

  /** The message of a head chat that waits for quota, if any. */
  headPause(this: Heart, sessionId: string): QuotaPause | null {
    const stored = this.headPauses().find((p) => p.sessionId === sessionId);
    if (!stored) return null;
    const { sessionId: _id, ...pause } = stored;
    return pause;
  }

  /**
   * The head answered the waiting message the heart sent it again: the pause ends. A message of the user that
   * joined it while that turn ran was not in it, so it goes on waiting and is due at once.
   */
  answeredHead(this: Heart, sessionId: string, sent: QuotaPause): void {
    const waiting = this.headPause(sessionId);
    if (!waiting) return;
    const key = `${HEAD_PAUSE}${sessionId}`;
    if (waiting.message === sent.message) {
      this.d.db.run("DELETE FROM kv WHERE key = ?", key);
      return;
    }
    const later = waiting.message.startsWith(sent.message)
      ? waiting.message.slice(sent.message.length).trim()
      : waiting.message;
    this.d.db.kvSet(key, JSON.stringify({ ...waiting, message: later, retryAt: this.now().toISOString() }));
  }

  /** Make a head chat's waiting message due now and send it, when it has one. */
  wakeHead(this: Heart, sessionId: string): void {
    const waiting = this.headPause(sessionId);
    if (!waiting) return;
    this.d.db.kvSet(
      `${HEAD_PAUSE}${sessionId}`,
      JSON.stringify({ ...waiting, retryAt: this.now().toISOString() }),
    );
    this.continuePausedHeads();
  }

  /** The head chats whose message waits for quota. */
  headPauses(this: Heart): Array<QuotaPause & { sessionId: string }> {
    return this.d.db
      .all<{ key: string; value: string }>("SELECT key, value FROM kv WHERE key LIKE ?", `${HEAD_PAUSE}%`)
      .flatMap((row) => {
        try {
          return [
            { ...StoredHeadPause.parse(JSON.parse(row.value)), sessionId: row.key.slice(HEAD_PAUSE.length) },
          ];
        } catch (e) {
          this.d.log?.warn(`unreadable quota pause of head chat ${row.key}: ${String(e)}`);
          return [];
        }
      });
  }

  /** Make the matching head pauses due now; returns the chats. */
  wakeHeads(this: Heart, match: PauseMatch): string[] {
    const retryAt = this.now().toISOString();
    const woken = this.headPauses().filter((p) =>
      "project" in match
        ? this.sessions.get(p.sessionId)?.project === match.project
        : p.runtime === match.runtime && p.window === match.window,
    );
    for (const { sessionId, ...pause } of woken)
      this.d.db.kvSet(`${HEAD_PAUSE}${sessionId}`, JSON.stringify({ ...pause, retryAt }));
    if (woken.length > 0) void Promise.resolve().then(() => this.continuePausedHeads());
    return woken.map((p) => p.sessionId);
  }

  /**
   * Send every head chat whose quota pause is due its message again, in the background; it answers once. A chat whose
   * session a restart ended is started again from its own messages (its row reads ended after boot recovery, so only an
   * archived chat, or one boros no longer knows, drops its waiting message). The global head starts a new session, which
   * the waiting message moves to.
   */
  continuePausedHeads(this: Heart): void {
    const now = this.now().getTime();
    for (const { sessionId, ...pause } of this.headPauses()) {
      if (Date.parse(pause.retryAt) > now || this.unpausing.has(sessionId)) continue;
      const info = this.sessions.get(sessionId);
      if (!info || info.chat?.archivedAt || (info.kind !== "head" && info.kind !== "global")) {
        this.d.db.run("DELETE FROM kv WHERE key = ?", `${HEAD_PAUSE}${sessionId}`);
        continue;
      }
      this.unpausing.add(sessionId);
      let target = sessionId;
      const send = async () => {
        try {
          let head = info;
          if (!this.sessions.isLive(sessionId)) {
            if (info.kind === "global") {
              head = this.head(null);
              if (head.id !== sessionId) {
                this.d.db.run("DELETE FROM kv WHERE key = ?", `${HEAD_PAUSE}${sessionId}`);
                this.d.db.kvSet(`${HEAD_PAUSE}${head.id}`, JSON.stringify(pause));
                target = head.id;
              }
            } else head = this.reviveChat(sessionId);
          }
          await this.headTurn(
            head,
            `The runtime's quota stopped your last turn: continue it where it stopped. The message you were answering:\n\n${pause.message}`,
            "heart",
            { resuming: pause },
          );
        } catch (e) {
          // Tried again later, not on every tick; what waits now may hold a later message of the user too.
          const retry = this.d.settings.get().feast.quotaRetryMinutes * 60_000;
          this.d.db.kvSet(
            `${HEAD_PAUSE}${target}`,
            JSON.stringify({
              ...(this.headPause(target) ?? pause),
              retryAt: new Date(now + retry).toISOString(),
            }),
          );
          throw e;
        } finally {
          this.unpausing.delete(sessionId);
        }
      };
      this.inBackground(send(), `continuing a head chat after a quota pause`);
    }
  }

  /** End matching interview pauses now; returns their cards. */
  wakeInterviews(this: Heart, match: PauseMatch): string[] {
    const cards = this.interviews.wake(match);
    // After the current work: this is also called while a session's events are being read.
    if (cards.length > 0) void Promise.resolve().then(() => this.continuePausedInterviews());
    return cards;
  }

  /**
   * `boros resume <project>`: the user says the quota is back. Every quota pause of the project ends at once: its
   * stored wake-ups become due, its paused cards resend their message in the same session and branch, parked ones
   * start again on their branch, its paused interviews continue, and an eat paused for quota resumes. The last
   * readings' percentages stop counting, so the eat is not paused again by them; the next reading tells.
   */
  async resumeQuota(this: Heart, projectSlug: string, actor: "user" | "head" = "user"): Promise<string> {
    return this.systemEvents.command(
      { project: this.eventProject(projectSlug), actor, command: "resume" },
      (refuse) => this.runResume(projectSlug, refuse),
    );
  }

  async runResume(this: Heart, projectSlug: string, refuse: Refuse): Promise<string> {
    const project = this.projects.get(projectSlug);
    this.d.db.kvSet("activity.last", this.now().toISOString());
    // The CLI calls this directly, past eatStateHold: an eat-locked project's eat paused for quota is never turned
    // back on, so the resume refuses with the lock's reason instead of reporting a resumed eat (FIX-235).
    const paused = this.economy.eatState(project.slug);
    if (paused.state === "paused" && paused.reason === "usage" && this.economy.locked(project.slug))
      return refuse(eatLockedReason(project.slug));
    const cards = [
      ...this.runner.wakeQuota({ project: project.slug }),
      ...this.wakeResearch({ project: project.slug }),
      ...this.wakeJudges({ project: project.slug }),
    ];
    const interviews = [
      ...this.wakeInterviews({ project: project.slug }),
      ...this.wakeHeads({ project: project.slug }).map(() => "a head chat"),
    ];
    const eat = this.economy.eatState(project.slug);
    const quotaEat = eat.state === "paused" && eat.reason === "usage";
    if (cards.length === 0 && interviews.length === 0 && !quotaEat)
      return refuse(`Nothing of ${project.slug} is paused for quota.`);
    for (const runtime of new Set([this.economy.runtime(), ...this.usage.all().map((u) => u.runtime)])) {
      this.usage.forget(runtime, "session");
      this.usage.forget(runtime, "weekly");
    }
    if (quotaEat) this.economy.resume(project.slug, "You resumed it");
    await this.tick();
    return [
      cards.length > 0 ? `Resumed ${cards.join(", ")}: each continues in its own session.` : null,
      interviews.length > 0 ? `Resumed the interview(s) of ${interviews.join(", ")}.` : null,
      quotaEat ? `The eat of ${project.slug} resumed.` : null,
      "If the quota is still used up, they pause again by themselves.",
    ]
      .filter((l): l is string => l !== null)
      .join(" ");
  }
}
