import { join } from "node:path";
import { memoryLink, SupervisorClient, SupervisorHost } from "@boros/supervisor";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { SupervisedSessions } from "../runtimes/supervised";
import { hosted } from "../runtimes/supervisor-process";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type RuntimeAdapter,
  type StartOptions,
} from "../runtimes/types";
import { SettingsStore } from "../settings/store";
import { SessionManager, type StartSession } from "./manager";

const brain = join(import.meta.dirname, "../../../../brain");

/** A fake runtime whose turns end when the test says so, so a turn can outlive a heart. */
class GatedRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  received: string[] = [];
  private sessions: Array<Channel<AgentEvent>> = [];

  async status() {
    return { installed: true, version: "gated", detail: "test double" };
  }

  start(_opts: StartOptions): AgentSession {
    const events = new Channel<AgentEvent>();
    this.sessions.push(events);
    events.push({ type: "session", runtimeSessionId: `gated-${this.sessions.length}` });
    return {
      events,
      send: (text) => this.received.push(text),
      interrupt: async () => {},
      close: () => events.close(),
    };
  }

  say(text: string, session = 0): void {
    this.sessions[session]?.push({ type: "text", text });
  }

  /** The runtime's stream ends by itself (the agent process exited). */
  endStream(session = 0): void {
    this.sessions[session]?.close();
  }

  finish(text: string, session = 0): void {
    this.sessions[session]?.push({
      type: "result",
      isError: false,
      text,
      costUsd: 0.01,
      durationMs: 5,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    });
  }
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!check()) throw new Error("timed out");
};

function setup() {
  const root = tempDir("supervised");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(root, "settings.yaml"),
    changelogFile: join(root, "changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: { fang: [{ runtime: "fake", tier: "standard" }] },
  });
  const db = new Db(":memory:");
  const runtime = new GatedRuntime();
  let host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
  /** One heart process: its own connection to the supervisor, its own session manager, the same state. */
  const heart = () => {
    const supervisor = new SupervisedSessions(async () => {
      const { host: end, client } = memoryLink();
      host.connect(end);
      return new SupervisorClient(client);
    });
    const lost: string[] = [];
    const sessions = new SessionManager({
      db,
      hub: new Hub(),
      settings,
      adapters: { fake: runtime },
      transcriptsDir: join(root, "transcripts"),
      usage: { onRateLimit: () => {} },
      isolated: () => true,
      brainVersion: "test",
      tempRoot: join(root, "tmp"),
      supervisor,
      lost: (info, why) => lost.push(`${info.id}: ${why}`),
    });
    return { sessions, supervisor, lost };
  };
  const spec: StartSession = {
    project: "app",
    kind: "fang",
    role: "fang",
    risk: "low",
    title: "APP-1 a card",
    cardId: "APP-1",
    cwd: root,
    level: "executor",
    instructions: "work",
    readDirs: [],
    skillDirs: [],
    allowWebSearch: false,
  };
  return {
    runtime,
    heart,
    spec,
    host: () => host,
    supervisorCrashes: () => host.stop(),
    newSupervisor: () => {
      host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
    },
  };
}

const texts = (sessions: SessionManager, id: string) =>
  sessions.messages(id).map((m) => `${m.role}: ${m.text}`);

describe("sessions under the session supervisor", () => {
  it("keeps a session running across a heart restart, and the next heart receives all its output", async () => {
    const { runtime, heart, spec } = setup();
    const first = heart();
    const info = first.sessions.start(spec);
    void first.sessions.send(info.id, "implement the card", "heart");
    await until(() => runtime.received.length === 1);
    runtime.say("half way");
    await until(() => texts(first.sessions, info.id).includes("assistant: half way"));

    // The heart stops mid-turn; the agent goes on without it.
    first.sessions.detach();
    await first.supervisor.disconnect();
    runtime.say("written while the heart was away");
    runtime.finish("done while away");

    const second = heart();
    const [back, ...others] = await second.sessions.reattach();
    expect(others).toEqual([]);
    expect(back?.info.id).toBe(info.id);
    const turn = await back?.turn;
    expect(turn).toMatchObject({ text: "done while away", isError: false });
    expect(texts(second.sessions, info.id)).toEqual([
      "system: implement the card",
      "assistant: half way",
      "assistant: written while the heart was away",
    ]);
    expect(second.sessions.isLive(info.id)).toBe(true);
    expect(second.sessions.get(info.id)?.state).toBe("waiting_user");
  });

  it("goes on talking to a reattached session", async () => {
    const { runtime, heart, spec } = setup();
    const first = heart();
    const info = first.sessions.start(spec);
    await until(() => first.sessions.runtimeSessionId(info.id) !== null);
    first.sessions.detach();
    await first.supervisor.disconnect();

    const second = heart();
    const [back] = await second.sessions.reattach();
    expect(back?.turn).toBeNull();
    const reply = second.sessions.send(info.id, "next step", "heart");
    await until(() => runtime.received.includes("next step"));
    runtime.finish("next step done");
    expect((await reply).text).toBe("next step done");
  });

  it("marks a session lost when the supervisor crashes, and tells whoever awaited its turn", async () => {
    const { runtime, heart, spec, supervisorCrashes } = setup();
    const h = heart();
    const info = h.sessions.start(spec);
    const turn = h.sessions.send(info.id, "implement the card", "heart");
    await until(() => runtime.received.length === 1);
    supervisorCrashes();
    const result = await turn;
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Session lost");
    expect(h.sessions.isLost(info.id)).toBe(true);
    expect(h.sessions.get(info.id)?.state).toBe("ended");
    expect(h.sessions.isLive(info.id)).toBe(false);
    expect(texts(h.sessions, info.id).at(-1)).toContain(
      "system: Session lost: the session supervisor stopped",
    );
    expect(h.lost).toEqual([`${info.id}: the session supervisor stopped`]);
  });

  it("marks a session lost when the supervisor died while the heart was away", async () => {
    const { runtime, heart, spec, supervisorCrashes, newSupervisor } = setup();
    const first = heart();
    const info = first.sessions.start(spec);
    void first.sessions.send(info.id, "implement the card", "heart");
    await until(() => runtime.received.length === 1);
    first.sessions.detach();
    await first.supervisor.disconnect();
    supervisorCrashes();
    newSupervisor();

    const second = heart();
    expect(await second.sessions.reattach()).toEqual([]);
    expect(second.sessions.isLost(info.id)).toBe(true);
    expect(second.sessions.get(info.id)?.state).toBe("ended");
    expect(second.lost).toEqual([`${info.id}: the session supervisor no longer runs it`]);
  });

  it("starts the next session on a new supervisor after a crash", async () => {
    const { runtime, heart, spec, supervisorCrashes, newSupervisor } = setup();
    const h = heart();
    const lostOne = h.sessions.start(spec);
    await until(() => h.sessions.runtimeSessionId(lostOne.id) !== null);
    supervisorCrashes();
    await until(() => h.sessions.isLost(lostOne.id));
    newSupervisor();
    const next = h.sessions.start(spec);
    const turn = h.sessions.send(next.id, "again", "heart");
    await until(() => runtime.received.includes("again"));
    runtime.finish("fine", 1);
    expect((await turn).text).toBe("fine");
    expect(h.sessions.isLost(next.id)).toBe(false);
  });

  it("lets the supervisor drop a session whose runtime ended on its own, so its id can start again", async () => {
    const { runtime, heart, spec, host } = setup();
    const h = heart();
    const info = h.sessions.start({ ...spec, id: "chat-1" });
    await until(() => h.sessions.runtimeSessionId(info.id) !== null);
    runtime.endStream(0);
    await until(() => !h.sessions.isLive(info.id));
    await until(() => host().list().length === 0);
    expect(h.sessions.get(info.id)?.state).toBe("ended");

    const again = h.sessions.start({ ...spec, id: "chat-1" });
    const turn = h.sessions.send(again.id, "hello again", "heart");
    await until(() => runtime.received.includes("hello again"));
    runtime.finish("back", 1);
    expect((await turn).text).toBe("back");
  });

  it("never marks lost a session the heart ended itself", async () => {
    const { heart, spec, supervisorCrashes } = setup();
    const h = heart();
    const info = h.sessions.start(spec);
    h.sessions.end(info.id);
    supervisorCrashes();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.sessions.isLost(info.id)).toBe(false);
    expect(h.lost).toEqual([]);
  });
});
