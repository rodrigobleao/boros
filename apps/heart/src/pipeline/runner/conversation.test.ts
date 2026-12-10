import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { memoryLink, SupervisorClient, SupervisorHost } from "@boros/supervisor";
import { afterEach, describe, expect, it } from "vitest";
import { git, newCard, setup, stopHeart, until } from "../../../test/heart-setup";
import { SupervisedSessions } from "../../runtimes/supervised";
import { hosted } from "../../runtimes/supervisor-process";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type RuntimeAdapter,
  type StartOptions,
} from "../../runtimes/types";

afterEach(stopHeart);

/** A fake runtime whose turns end only when the test says so. */
class GatedRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  readonly sessions: Array<{ opts: StartOptions; received: string[]; events: Channel<AgentEvent> }> = [];

  async status() {
    return { installed: true, version: "gated", detail: "test double" };
  }

  start(opts: StartOptions): AgentSession {
    const session = { opts, received: [] as string[], events: new Channel<AgentEvent>() };
    this.sessions.push(session);
    session.events.push({ type: "session", runtimeSessionId: `gated-${this.sessions.length}` });
    return {
      events: session.events,
      send: (text) => session.received.push(text),
      interrupt: async () => {},
      close: () => session.events.close(),
    };
  }

  fang() {
    return this.sessions.filter((s) => s.opts.level === "executor").at(-1);
  }

  answer(text: string): void {
    const events = this.fang()?.events;
    events?.push({ type: "text", text });
    events?.push({
      type: "result",
      isError: false,
      text,
      costUsd: 0.01,
      durationMs: 5,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    });
  }
}

function supervised() {
  const runtime = new GatedRuntime();
  const host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
  const connect = () =>
    new SupervisedSessions(async () => {
      const { host: end, client } = memoryLink();
      host.connect(end);
      return new SupervisorClient(client);
    });
  return { runtime, connect, crash: () => host.stop() };
}

/** A card whose fang is in its first turn, under the session supervisor. */
async function runningCard() {
  const s = supervised();
  const t = setup({}, undefined, { supervisor: s.connect() });
  const project = t.heart.projects.get("app");
  await t.backend.createCard(
    project,
    Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
  );
  await t.heart.command("app", "bite", "APP-1");
  await until(() => (s.runtime.fang()?.received.length ?? 0) > 0);
  const fang = t.db.get<{ id: string }>("SELECT id FROM sessions WHERE kind = 'fang' AND card_id = 'APP-1'");
  const status = () => t.backend.cards.get("app/APP-1")?.status;
  const comments = () => t.backend.comments.filter((c) => c.card === "APP-1").map((c) => c.body);
  return { ...t, s, fangId: fang?.id ?? "", status, comments };
}

describe("a card whose fang session is lost mid-run", () => {
  it("is stopped as a crash that says the session was lost", async () => {
    const t = await runningCard();

    t.s.crash();
    await t.heart.idle();

    expect(t.status()).toBe("blocked");
    expect(t.comments().join("\n")).toContain("The fang's session was lost");
  });

  it("keeps the fang's uncommitted work on the card's branch", async () => {
    const t = await runningCard();
    const cwd = t.s.runtime.fang()?.opts.cwd ?? "";
    writeFileSync(join(cwd, "src-note.txt"), "half done\n");

    t.s.crash();
    await t.heart.idle();

    const branch = t.db.kvGet("branch:app/APP-1") ?? "";
    expect(git(t.code, "show", `${branch}:src-note.txt`)).toContain("half done");
  });

  it("is stopped when the session was lost while the card waited for the user", async () => {
    const t = await runningCard();
    t.s.runtime.answer(
      '```boros-report\n{"status": "needs_decision", "summary": "s", "question": "Publish?", "options": ["yes", "no"], "recommendation": "no", "kind": "publish", "irreversible": true}\n```',
    );
    await until(() => t.status() === "needs_decision");

    t.s.crash();
    await until(() => t.heart.sessions.isLost(t.fangId));
    await t.heart.chat(t.fangId, "yes");
    await t.heart.idle();

    expect(t.status()).toBe("blocked");
    expect(t.comments().join("\n")).toContain("The fang's session was lost");
  });
});
