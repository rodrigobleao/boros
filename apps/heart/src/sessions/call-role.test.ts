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
  type LlmCall,
  type RuntimeAdapter,
  type StartOptions,
} from "../runtimes/types";
import { SettingsStore } from "../settings/store";
import { SessionManager, type StartSession } from "./manager";

const brain = join(import.meta.dirname, "../../../../brain");

const call: LlmCall = {
  provider: "fake",
  responseModel: "opus",
  latencyMs: 1,
  inputTokens: 1,
  outputTokens: 1,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  reasoningOutputTokens: null,
  webSearchRequests: 0,
};

class CallingRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  channel = new Channel<AgentEvent>();
  async status() {
    return { installed: true, version: "t", detail: "test double" };
  }
  start(_opts: StartOptions): AgentSession {
    this.channel.push({ type: "session", runtimeSessionId: "r1" });
    return {
      events: this.channel,
      send: () => {},
      interrupt: async () => {},
      close: () => this.channel.close(),
    };
  }
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!check()) throw new Error("timed out");
};

describe("the role of every llm_calls row", () => {
  it("records the session's role for calls made before and after a heart restart", async () => {
    const root = tempDir("call-role");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(root, "settings.yaml"),
      changelogFile: join(root, "changelog.jsonl"),
    });
    settings.update({
      runtimes: { fake: { enabled: true } },
      roles: { chew: [{ runtime: "fake", tier: "standard" }] },
    });
    const db = new Db(":memory:");
    const runtime = new CallingRuntime();
    const host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
    const heart = () => {
      const supervisor = new SupervisedSessions(async () => {
        const { host: end, client } = memoryLink();
        host.connect(end);
        return new SupervisorClient(client);
      });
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
      });
      return { sessions, supervisor };
    };
    const spec: StartSession = {
      project: "app",
      kind: "chew",
      role: "chew",
      risk: "low",
      title: "APP-1 review",
      cardId: "APP-1",
      cwd: root,
      level: "investigator",
      instructions: "review",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    };
    const rows = () => db.all<{ role: string | null }>("SELECT role FROM llm_calls");

    const first = heart();
    const info = first.sessions.start(spec);
    void first.sessions.send(info.id, "review it", "heart");
    runtime.channel.push({ type: "llm_call", call });
    await until(() => rows().length === 1);
    first.sessions.detach();
    await first.supervisor.disconnect();

    const second = heart();
    await second.sessions.reattach();
    runtime.channel.push({ type: "llm_call", call });
    await until(() => rows().length === 2);
    expect(rows()).toEqual([{ role: "chew" }, { role: "chew" }]);
    expect(db.all("SELECT 1 FROM llm_calls WHERE role IS NULL OR role = ''")).toEqual([]);
  });
});
