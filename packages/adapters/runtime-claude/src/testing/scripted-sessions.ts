import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { StartSession } from "../claude-runtime.ts";
import { result } from "./messages.ts";

type Started = { told: string; options: Options; interrupted: boolean; closed: boolean };

export function sessionsThatSay(...scripts: unknown[][]): { startSession: StartSession; started: Started[] } {
  const started: Started[] = [];
  const startSession: StartSession = ({ prompt, options }) => {
    const script = scripts[started.length] ?? [];
    const record: Started = { told: "", options, interrupted: false, closed: false };
    started.push(record);
    let interrupt: () => void = () => {};
    const interrupted = new Promise<void>((resolve) => {
      interrupt = resolve;
    });
    async function* messages() {
      const first = await prompt[Symbol.asyncIterator]().next();
      const content = first.done ? "" : first.value.message.content;
      record.told = typeof content === "string" ? content : "";
      yield* script;
      const hasResult = script.some((message) => JSON.stringify(message).includes('"type":"result"'));
      if (hasResult) return;
      await interrupted;
      yield result({ subtype: "error_during_execution", is_error: true, structured_output: undefined });
    }
    return Object.assign(messages(), {
      interrupt: async () => {
        record.interrupted = true;
        interrupt();
      },
      close: () => {
        record.closed = true;
      },
    });
  };
  return { startSession, started };
}

type MessageAfterPause = { readonly pauseMs: number; readonly message: unknown };

export function sessionThatPauses(...script: readonly MessageAfterPause[]): StartSession {
  return ({ options }) => {
    const aborted = new Promise<never>((_, reject) => {
      options.abortController?.signal.addEventListener("abort", () => reject(new Error("It was aborted.")));
    });
    async function* messages() {
      for (const { pauseMs, message } of script) {
        await Promise.race([aborted, new Promise((resolve) => setTimeout(resolve, pauseMs))]);
        yield message;
      }
    }
    return Object.assign(messages(), { interrupt: async () => undefined, close: () => {} });
  };
}
