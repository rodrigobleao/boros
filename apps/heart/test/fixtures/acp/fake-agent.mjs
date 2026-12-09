#!/usr/bin/env node
// A fake ACP agent over stdio for the adapter's tests: no model, no network. Each line of a prompt that starts with
// `@` is a directive the agent carries out in order, reporting each outcome as message text:
//   @say <text>                    a message chunk
//   @tool <kind> <title>           a tool_call update
//   @read <path>                   fs/read_text_file
//   @write <path> <content>        fs/write_text_file
//   @run <command> [args…]         terminal/create, wait_for_exit, output, release
//   @permission <kind> [path]      session/request_permission
//   @call <method>                 an unknown client method
//   @usage <in> <out> <cacheRead>  report usage with the prompt's answer
//   @hang                          wait for session/cancel, then stop with `cancelled`
//   @stop <reason>                 the prompt's stop reason
//   @crash                         exit at once
// Every message the agent receives is appended to $FAKE_ACP_LOG as one JSON line.
// $FAKE_ACP_AUTH=1 makes session/new fail as a logged-out agent does.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env.FAKE_ACP_LOG;
let nextId = 1;
const pending = new Map();
let cancel = null;

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ id, method, params });
  });
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
const say = (sessionId, text) =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const outcome = (r) =>
  r.error ? `error ${r.error.code} ${r.error.message}` : `ok ${JSON.stringify(r.result)}`;

async function prompt(params) {
  const { sessionId } = params;
  const text = params.prompt.map((b) => b.text ?? "").join("");
  let stopReason = "end_turn";
  let usage = null;
  for (const line of text.split("\n")) {
    const [directive, ...rest] = line.trim().split(" ");
    switch (directive) {
      case "@say":
        say(sessionId, rest.join(" "));
        break;
      case "@tool":
        update(sessionId, {
          sessionUpdate: "tool_call",
          toolCallId: `call-${nextId++}`,
          kind: rest[0],
          title: rest.slice(1).join(" "),
          status: "pending",
        });
        break;
      case "@read":
        say(
          sessionId,
          `read: ${outcome(await request("fs/read_text_file", { sessionId, path: rest[0] }))}\n`,
        );
        break;
      case "@write":
        say(
          sessionId,
          `write: ${outcome(await request("fs/write_text_file", { sessionId, path: rest[0], content: rest.slice(1).join(" ") }))}\n`,
        );
        break;
      case "@run": {
        const created = await request("terminal/create", {
          sessionId,
          command: rest[0],
          args: rest.slice(1),
        });
        if (created.error) {
          say(sessionId, `run: ${outcome(created)}\n`);
          break;
        }
        const ref = { sessionId, terminalId: created.result.terminalId };
        const exit = await request("terminal/wait_for_exit", ref);
        const output = await request("terminal/output", ref);
        await request("terminal/release", ref);
        say(sessionId, `run: exit ${exit.result.exitCode} output ${JSON.stringify(output.result.output)}\n`);
        break;
      }
      case "@permission": {
        const r = await request("session/request_permission", {
          sessionId,
          toolCall: {
            toolCallId: `call-${nextId++}`,
            title: `${rest[0]} ${rest[1] ?? ""}`,
            kind: rest[0],
            locations: rest[1] ? [{ path: rest[1] }] : [],
          },
          options: [
            { optionId: "yes", name: "Allow", kind: "allow_once" },
            { optionId: "always", name: "Always allow", kind: "allow_always" },
            { optionId: "no", name: "Reject", kind: "reject_once" },
          ],
        });
        say(sessionId, `permission: ${JSON.stringify(r.result?.outcome ?? r.error)}\n`);
        break;
      }
      case "@call":
        say(sessionId, `call: ${outcome(await request(rest[0], { sessionId }))}\n`);
        break;
      case "@usage":
        usage = {
          inputTokens: Number(rest[0]),
          outputTokens: Number(rest[1]),
          cachedReadTokens: Number(rest[2]),
        };
        break;
      case "@hang":
        await new Promise((resolve) => {
          cancel = resolve;
        });
        stopReason = "cancelled";
        break;
      case "@stop":
        stopReason = rest[0];
        break;
      case "@crash":
        process.exit(3);
        break;
      default:
        break;
    }
  }
  return usage ? { stopReason, usage } : { stopReason };
}

async function handle(m) {
  switch (m.method) {
    case "initialize":
      return { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] };
    case "session/new":
      if (process.env.FAKE_ACP_AUTH === "1") throw { code: -32000, message: "Authentication required" };
      return {
        sessionId: `sess-${process.pid}`,
        models: {
          currentModelId: "fake/default",
          availableModels: [{ modelId: "fake/default" }, { modelId: "fake/smart" }],
        },
      };
    case "session/load":
      // History is replayed before the answer, as ACP asks.
      say(m.params.sessionId, "replayed history");
      return null;
    case "session/set_model":
      return {};
    case "session/prompt":
      return prompt(m.params);
    default:
      throw { code: -32601, message: `method not found: ${m.method}` };
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (log) appendFileSync(log, `${line}\n`);
  if (m.method === "session/cancel") {
    cancel?.();
    cancel = null;
    return;
  }
  if (m.method !== undefined) {
    handle(m).then(
      (result) => send({ id: m.id, result }),
      (error) => send({ id: m.id, error }),
    );
    return;
  }
  const resolve = pending.get(m.id);
  pending.delete(m.id);
  resolve?.(m);
});
lines.on("close", () => process.exit(0));
