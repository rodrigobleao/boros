import type { HookJSONOutput, Options } from "@anthropic-ai/claude-agent-sdk";
import { followPathToItsPlace } from "@boros/jobs";
import type { StartSession } from "../claude-runtime.ts";
import { init, result, SESSION, toolCall, toolResult } from "./messages.ts";

export type CommandOfSession = {
  readonly tool?: string;
  readonly takesEffect?: () => void;
};

export type CallSeen =
  | { readonly kind: "carried_out"; readonly given: unknown }
  | { readonly kind: "refused"; readonly answer: HookJSONOutput; readonly interruptedBefore: boolean };

export type SessionSeen = { readonly calls: CallSeen[]; interrupts: number; closed: boolean };

function readWhereEachNameLeadsNow(filesystem: NonNullable<Options["sandbox"]>["filesystem"]) {
  const placesOf = (names: readonly string[] = []) => names.map((name) => followPathToItsPlace(name).place);
  return { filesystem, write: placesOf(filesystem?.allowWrite), read: placesOf(filesystem?.allowRead) };
}

async function askHooksBeforeCall({ hooks }: Options, tool: string, id: string): Promise<HookJSONOutput> {
  const signal = new AbortController().signal;
  const input = {
    hook_event_name: "PreToolUse",
    tool_name: tool,
    tool_input: {},
    tool_use_id: id,
    session_id: SESSION,
    transcript_path: "",
    cwd: "",
  } as const;
  for (const hook of (hooks?.PreToolUse ?? []).flatMap((matcher) => matcher.hooks)) {
    const answer = await hook(input, id, { signal });
    if (Object.keys(answer).length > 0) return answer;
  }
  return {};
}

export function sessionsWithCommands(commands: readonly CommandOfSession[]) {
  const sessions: SessionSeen[] = [];
  const startSession: StartSession = ({ options }) => {
    const seen: SessionSeen = { calls: [], interrupts: 0, closed: false };
    sessions.push(seen);
    async function* messages(): AsyncGenerator<unknown> {
      yield init;
      for (const [index, { tool = "Bash", takesEffect }] of commands.entries()) {
        const id = `call-${index}`;
        yield toolCall(id, tool, { command: "a command" });
        const answer = await askHooksBeforeCall(options, tool, id);
        if (Object.keys(answer).length === 0) {
          seen.calls.push({
            kind: "carried_out",
            given: readWhereEachNameLeadsNow(options.sandbox?.filesystem),
          });
          takesEffect?.();
        } else seen.calls.push({ kind: "refused", answer, interruptedBefore: seen.interrupts > 0 });
        yield toolResult(id);
      }
      yield result(
        seen.interrupts > 0
          ? { subtype: "error_during_execution", is_error: true, structured_output: undefined }
          : {},
      );
    }
    return Object.assign(messages(), {
      interrupt: async () => {
        seen.interrupts += 1;
      },
      close: () => {
        seen.closed = true;
      },
    });
  };
  return { startSession, sessions };
}
