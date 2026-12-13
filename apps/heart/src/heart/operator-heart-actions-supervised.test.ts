import { Card } from "@boros/shared";
import { memoryLink, SupervisorClient, SupervisorHost } from "@boros/supervisor";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, newCard, replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { Heart } from "../heart";
import { SupervisedSessions } from "../runtimes/supervised";
import { hosted } from "../runtimes/supervisor-process";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type RuntimeAdapter,
  type StartOptions,
} from "../runtimes/types";
import { HEART_RESTART_KEY } from "./actions";

afterEach(stopHeart);

/** A fake runtime whose turns end only when the test says so: a fang's turn outlives the heart that started it. */
class GatedRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  sessions: Array<{ opts: StartOptions; events: Channel<AgentEvent> }> = [];
  received = 0;
  interrupts = 0;

  async status() {
    return { installed: true, version: "gated", detail: "test double" };
  }

  start(opts: StartOptions): AgentSession {
    const session = { opts, events: new Channel<AgentEvent>() };
    this.sessions.push(session);
    session.events.push({ type: "session", runtimeSessionId: `gated-${this.sessions.length}` });
    return {
      events: session.events,
      send: () => {
        this.received++;
      },
      interrupt: async () => {
        this.interrupts++;
      },
      close: () => session.events.close(),
    };
  }

  of(level: StartOptions["level"]) {
    return this.sessions.find((s) => s.opts.level === level);
  }
}

describe("restart_heart under the session supervisor (HEART-157, ADR 0058)", () => {
  it("restarts through the service controller without Face ID, reattaches running sessions and posts the result to the chat that asked", async () => {
    const runtime = new GatedRuntime();
    const host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
    const connect = () =>
      new SupervisedSessions(async () => {
        const { host: end, client } = memoryLink();
        host.connect(end);
        return new SupervisorClient(client);
      });
    // The service controller is a fake that counts restarts.
    const restarts: string[] = [];
    const t = setup({}, undefined, {
      supervisor: connect(),
      update: { restart: () => restarts.push("restart") },
    });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => runtime.of("executor") !== undefined && runtime.received > 0);
    const fang = t.heart.runner.fangOf("app", "APP-1");
    if (!fang) throw new Error("APP-1 has no fang");
    const chat = t.heart.head("app");

    const answer = await t.heart.heartAction(
      "app",
      { action: "restart_heart", reason: "stale state" },
      chat.id,
    );
    expect(answer).toContain(
      "running sessions keep running in the supervisor and the next heart reattaches them",
    );
    await until(() => restarts.length === 1);
    expect(restarts).toEqual(["restart"]);
    // With a supervisor nothing is checkpointed: the fang's turn was never interrupted, and the card still runs.
    expect(runtime.interrupts).toBe(0);
    expect((await t.backend.listCards(project)).find((c) => c.id === "APP-1")?.status).toBe("in_progress");

    // The process exits; launchd starts the next heart on the same state and supervisor.
    t.heart.stop();
    t.heart.sessions.detach();
    const next = new Heart({ ...t.heart.d, supervisor: connect() });
    replaceHeart(next);
    next.start(60_000);
    await until(() => chatSays(next, chat.id, "The heart restarted as restart_heart asked"));
    expect(chatSays(next, chat.id, "Running sessions were reattached")).toBe(true);
    // The fang's session outlived the restart and is attached to the next heart, still working.
    expect(host.list().map((s) => s.sessionId)).toContain(fang);
    expect(t.db.get<{ state: string }>("SELECT state FROM sessions WHERE id = ?", fang)?.state).not.toBe(
      "ended",
    );
    expect(t.db.kvGet(HEART_RESTART_KEY)).toBe("");
  });
});
