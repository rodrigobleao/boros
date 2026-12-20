import { fork } from "node:child_process";
import { join } from "node:path";
import { CardDetails, ChatMessage, InterviewQueueView, SessionInfo } from "@boros/shared";
import { z } from "zod";
import type { AgentOptions } from "../e2e/agents";
import { type GitHubState, readGitHubState } from "../e2e/fake-github";
import type { World } from "../e2e/world";
import { type AgentsView, Answer, type Ask, type ProcessConfig } from "./protocol";

export interface BootOptions {
  agents?: AgentOptions;
  /** Calls to GitHub that never answer. */
  hold?: ProcessConfig["hold"];
}

/** The folders of the world: what a killed process leaves behind. */
export function onDisk(world: World): { repos: string; github: string } {
  const root = join(world.paths.home, "..");
  return { repos: join(root, "github"), github: join(root, "github.json") };
}

export function github(world: World): GitHubState {
  return readGitHubState(onDisk(world).github);
}

const PendingActions = z.object({
  pendingActions: z.array(z.object({ id: z.string(), summary: z.string() })),
});
const Ok = z.object({ ok: z.boolean() });
const Reply = z.object({ reply: z.string() });

type Question = { kind: "request"; path: string; body?: unknown } | { kind: "agents" };

/** Starts a heart in a process of its own on the world. */
export async function boot(world: World, options: BootOptions = {}) {
  const config: ProcessConfig = {
    paths: world.paths,
    ...onDisk(world),
    agents: options.agents ?? {},
    hold: options.hold ?? {},
  };
  const child = fork(join(import.meta.dirname, "heart-process.ts"), [JSON.stringify(config)], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream?.on("data", (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4_000);
    });
  const exited = new Promise<NodeJS.Signals | null>((resolve) =>
    child.once("exit", (_code, signal) => resolve(signal)),
  );
  const waiting = new Map<number, (answer: Answer) => void>();
  let asked = 0;
  await new Promise<void>((resolve, reject) => {
    child.on("message", (message) => {
      const answer = Answer.parse(message);
      if (answer.kind === "ready") resolve();
      else waiting.get(answer.id)?.(answer);
    });
    void exited.then(() => reject(new Error(`the heart process ended before it was ready:\n${output}`)));
  });

  function ask(question: Question): Promise<Answer> {
    const id = ++asked;
    const message: Ask = { ...question, id };
    return new Promise((resolve, reject) => {
      waiting.set(id, (answer) => {
        waiting.delete(id);
        resolve(answer);
      });
      void exited.then(() => reject(new Error(`the heart process ended:\n${output}`)));
      child.send(message, (error) => {
        if (error) reject(error);
      });
    });
  }

  async function call<T>(schema: z.ZodType<T>, path: string, body?: unknown): Promise<T> {
    const answer = await ask({ kind: "request", path, body });
    if (answer.kind !== "response") throw new Error(`${path}: unexpected ${answer.kind} answer`);
    if (answer.status >= 400) throw new Error(`${path} answered ${answer.status}: ${answer.text}`);
    return schema.parse(JSON.parse(answer.text));
  }

  return {
    head: (project: string | null) => call(SessionInfo, "/api/head", { project }),
    say: async (sessionId: string, text: string) => {
      await call(Ok, "/api/chat", { sessionId, text });
    },
    messages: (sessionId: string) => call(z.array(ChatMessage), `/api/sessions/${sessionId}/messages`),
    pendingActions: async () => (await call(PendingActions, "/api/state")).pendingActions,
    approveAction: async (id: string) => {
      await call(Ok, `/api/actions/${id}/approve`, {});
    },
    command: async (project: string, command: string) =>
      (await call(Reply, "/api/command", { project, command })).reply,
    card: (project: string, id: string) => call(CardDetails, `/api/cards/${project}/${id}`),
    /** The user's approval of a merge that takes an irreversible step (boros#156); false while the card does not wait for one. */
    approveCard: async (project: string, id: string) =>
      (await call(Ok, `/api/cards/${project}/${id}/approve`, {})).ok,
    lickAll: async (project: string) => (await call(Reply, `/api/projects/${project}/interviews`, {})).reply,
    interviews: (project: string) =>
      call(InterviewQueueView.nullable(), `/api/projects/${project}/interviews`),
    agents: async (): Promise<AgentsView> => {
      const answer = await ask({ kind: "agents" });
      if (answer.kind !== "agents") throw new Error(`unexpected ${answer.kind} answer`);
      return answer.agents;
    },
    /** `kill -9`: nothing in the process runs again, no handler and no `finally`. */
    kill: async (): Promise<void> => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL");
      const signal = await exited;
      if (signal !== "SIGKILL") throw new Error(`the heart ended by ${signal}, not SIGKILL:\n${output}`);
    },
  };
}

export type Process = Awaited<ReturnType<typeof boot>>;
