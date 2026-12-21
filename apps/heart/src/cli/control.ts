import { homedir } from "node:os";
import { BiteAnswer, Effort, HeartRuns, RuntimeId, SelfConsumptionMode } from "@boros/shared";
import type { HomeSource } from "../paths";
import { type WaitStatus, waitingMessage } from "../volume/wait";
import { heartLogsText } from "./doctor";
import { plistPath } from "./install";

/** A request to the heart's local control endpoints (ADR 0022). */
export interface ControlRequest {
  path: string;
  body: Record<string, unknown>;
}

export const CONTROL_USAGE = [
  "boros status <project>             cards of a project, and what waits for you",
  "boros eat <project>                run ready cards",
  "boros bite <project> [card]        run the next ready card, or that one",
  "boros bask <project>               stop starting cards",
  "boros lick-all <project> [--long-term]  interview the backlog, a few chats at a time",
  "boros lick-stop <project>          open no new interview; lick all ends with the open ones",
  "boros analyze <project> <type>     start an analysis (backlog, throughput, architecture, messages, incidents, open); prints the measured cost of the last one",
  "boros resume <project>             end every quota pause now: paused cards and a paused eat resume",
  "boros self-consumption on|off [reason]  start ready cards by themselves, or stop; applies at the next tick",
  "boros say <project|global> <text>  write to the boros chat; prints its answer",
  "boros reply <project> <card> <text>  answer a card's fang",
  "boros retry <project> <card> [reason]  run a blocked card again",
  "boros model <project> <card> <runtime/model[:effort]|default>  pin a Ready or backlog card to a model, or remove its pin",
  "boros kill [project]               engage the kill switch: stop running cards, start none (global: no GitHub write)",
  "boros revive [project]             release the kill switch: stopped cards start again",
  "boros breaker close <project>      close the project's circuit breaker by hand: its cards start again",
  "boros decisions <project> [card]   decisions of a project, or of one card",
  "boros decisions accept <id>        accept a provisional decision",
  "boros decisions swap <id> [option] swap a decision; a backlog card implements it",
  "boros digest <project>             what boros did and decided for you: audit it, then acknowledge",
  "boros digest <project> accept|swap <item> [option]  accept or swap a digest's decision",
  "boros digest <project> undo <item> take back a digest's action",
  "boros digest <project> ack <item…|all>  acknowledge items",
  "boros inspect [tool] [--key value …]  run a read-only inspector tool; without a tool, list them; --help lists its arguments",
  "",
  "<card> is a card's id, #12 (or 12), repo#12, or its old AREA-N id; quote #12 in bash, where # starts a comment",
].join("\n");

const DECISION_ID = /^D-\d+$/;

/**
 * A card as the user named it (boros#891): the heart resolves `#12`, `repo#12` and old `AREA-N` ids. A bare `12`
 * is `#12`, since bash reads an unquoted `#12` as a comment.
 */
function cardArg(text: string): string {
  return /^\d+$/.test(text) ? `#${text}` : text;
}

/** `boros decisions …` (ADR 0025): accept and swap name a decision id; anything else names a project. */
function decisionsRequest(args: string[]): ControlRequest | null {
  const [first, second, ...rest] = args;
  if (!first) return null;
  if ((first === "accept" || first === "swap") && second && DECISION_ID.test(second)) {
    if (first === "accept") return { path: "/api/cli/decisions/accept", body: { id: second } };
    const option = rest.join(" ").trim();
    return { path: "/api/cli/decisions/swap", body: { id: second, ...(option ? { option } : {}) } };
  }
  return {
    path: "/api/cli/decisions",
    body: { project: first, ...(second ? { card: cardArg(second) } : {}) },
  };
}

const ITEM = /^#?(\d+)$/;

/** `boros digest …` (ADR 0026): the project's digest, or a verb on its items (`#3` or `3`). */
function digestRequest(project: string, args: string[]): ControlRequest | null {
  const [verb, ...rest] = args;
  if (!verb) return { path: "/api/cli/digest", body: { project } };
  if (verb === "ack" || verb === "acknowledge") {
    if (rest.length === 1 && rest[0] === "all")
      return { path: "/api/cli/digest/ack", body: { project, items: "all" } };
    const items = rest.map((r) => ITEM.exec(r)?.[1]);
    if (items.length === 0 || items.some((i) => i === undefined)) return null;
    return { path: "/api/cli/digest/ack", body: { project, items: items.map(Number) } };
  }
  const item = ITEM.exec(rest[0] ?? "")?.[1];
  if (!item || (verb !== "accept" && verb !== "swap" && verb !== "undo")) return null;
  const option = verb === "swap" ? rest.slice(1).join(" ").trim() : "";
  return {
    path: "/api/cli/digest/act",
    body: { project, item: Number(item), verb, ...(option ? { option } : {}) },
  };
}

/**
 * `boros model` (UI-52): `runtime/model` with an optional `:effort`, or `default` to remove the card's pin. Null when
 * the text is neither; whether the runtime offers the model is the heart's to check.
 */
function modelPin(text: string): Record<string, string> | null {
  const slash = text.indexOf("/");
  const runtime = RuntimeId.safeParse(text.slice(0, slash));
  if (slash < 0 || !runtime.success) return null;
  let model = text.slice(slash + 1);
  const colon = model.lastIndexOf(":");
  const effort = colon < 0 ? undefined : Effort.safeParse(model.slice(colon + 1));
  if (effort?.success) model = model.slice(0, colon);
  else if (colon >= 0 && model.slice(colon + 1) === "") return null;
  return model ? { runtime: runtime.data, model, ...(effort?.success ? { effort: effort.data } : {}) } : null;
}

const COMMANDS: Record<string, string> = { status: "rattle", eat: "eat", bite: "bite", bask: "bask" };

/** The request for a control command line, or null when it is unknown or incomplete. */
export function controlRequest(argv: string[]): ControlRequest | null {
  const [cmd, project, ...rest] = argv;
  // The kill switch (HEART-36): without a project it is the global one.
  if (cmd === "kill" || cmd === "revive")
    return rest.length === 0 ? { path: `/api/cli/${cmd}`, body: project ? { project } : {} } : null;
  if (!cmd || !project) return null;
  // A project's circuit breaker, closed by hand (boros#1428): `boros breaker close <project>`.
  if (cmd === "breaker")
    return project === "close" && rest.length === 1 && rest[0]
      ? { path: "/api/cli/breaker/close", body: { project: rest[0] } }
      : null;
  // Self-consumption (boros#1204) is the heart's, not a project's: its first word is the mode.
  if (cmd === "self-consumption") {
    const mode = SelfConsumptionMode.safeParse(project);
    if (!mode.success) return null;
    const reason = rest.join(" ").trim();
    return { path: "/api/cli/self-consumption", body: { mode: mode.data, ...(reason ? { reason } : {}) } };
  }
  if (cmd === "decisions") return decisionsRequest([project, ...rest]);
  if (cmd === "digest") return digestRequest(project, rest);
  if (cmd === "lick-all") {
    if (rest.length > 1 || (rest[0] !== undefined && rest[0] !== "--long-term")) return null;
    const arg = rest[0] === "--long-term" ? "all long-term" : "all";
    return { path: "/api/cli/command", body: { project, command: "lick", arg } };
  }
  if (cmd === "lick-stop")
    return rest.length === 0
      ? { path: "/api/cli/command", body: { project, command: "lick", arg: "stop" } }
      : null;
  if (cmd === "analyze")
    return rest.length === 1 && rest[0]
      ? { path: "/api/cli/analyze", body: { project, type: rest[0] } }
      : null;
  if (cmd === "resume") return rest.length === 0 ? { path: "/api/cli/resume", body: { project } } : null;
  const command = COMMANDS[cmd];
  if (command) {
    const arg = rest[0] !== undefined && command === "bite" ? cardArg(rest[0]) : rest[0];
    return { path: "/api/cli/command", body: { project, command, ...(arg ? { arg } : {}) } };
  }
  if (cmd === "say") {
    const text = rest.join(" ").trim();
    return text
      ? { path: "/api/cli/say", body: { project: project === "global" ? null : project, text } }
      : null;
  }
  const [named, ...words] = rest;
  if (!named) return null;
  const card = cardArg(named);
  const text = words.join(" ").trim();
  if (cmd === "reply") return text ? { path: "/api/cli/reply", body: { project, card, text } } : null;
  if (cmd === "retry")
    return { path: "/api/cli/retry", body: { project, card, ...(text ? { reason: text } : {}) } };
  if (cmd === "model") {
    if (words.length !== 1 || !text) return null;
    if (text === "default") return { path: "/api/cli/model", body: { project, card, model: null } };
    const model = modelPin(text);
    return model ? { path: "/api/cli/model", body: { project, card, model } } : null;
  }
  return null;
}

export interface ControlDeps {
  token: string;
  port: number;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

/** An error the heart answered with: the heart is running, so it is never a wait for its volume. */
export class HeartAnswerError extends Error {
  override name = "HeartAnswerError";
}

/** The heart answered that it cannot take the request now (a proxy or a heart between processes): ask again. */
export class HeartRestartingError extends Error {
  override name = "HeartRestartingError";
}

const RESTARTING_STATUS = new Set([502, 503]);

/**
 * POST a body to a control endpoint and return its parsed JSON answer (null when it is not JSON). Rejects with
 * HeartRestartingError on 502/503 and with HeartAnswerError, carrying the heart's reason, on any other failure.
 */
export async function postControl(
  deps: ControlDeps,
  path: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const res = await deps.fetch(`http://127.0.0.1:${deps.port}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${deps.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await res.json().catch(() => null);
  if (RESTARTING_STATUS.has(res.status)) throw new HeartRestartingError(`the heart answered ${res.status}`);
  if (!res.ok) {
    const error: unknown = typeof data === "object" && data !== null ? Reflect.get(data, "error") : undefined;
    throw new HeartAnswerError(
      (typeof error === "string" ? error : "") || `the heart answered ${res.status}`,
    );
  }
  return data;
}

/**
 * What `boros say` prints when the heart restarted while its Head answered (boros#1717): the heart stored the message
 * before the turn, and takes it up again after the restart in the same chat (ADR 0118).
 */
export const SAY_STORED =
  "boros restarted while its Head answered: your message is stored, and boros answers it after the restart in the chat you wrote to (the project's Boros Head chat, or the global chat for `boros say global`). Read the answer there; do not send the message again.";

/** Send a control request to the heart on this Mac; resolves to its reply, rejects with its error. */
export async function sendControl(deps: ControlDeps, request: ControlRequest): Promise<string> {
  const data = await postControl(deps, request.path, request.body);
  const field = (key: string): string => {
    const value: unknown = typeof data === "object" && data !== null ? Reflect.get(data, key) : undefined;
    return typeof value === "string" ? value : "";
  };
  // A head turn cut short (the heart restarting under it) leaves no answer: never print an empty one (FIX-228).
  if (request.path === "/api/cli/say" && !field("reply").trim()) throw new HeartAnswerError(SAY_STORED);
  const bite = BiteAnswer.safeParse(
    typeof data === "object" && data !== null ? Reflect.get(data, "bite") : undefined,
  );
  if (bite.success) return biteText(bite.data);
  return field("reply") || "ok";
}

/** What `boros bite` prints (FIX-69): the heart's reply, saying whether the card was refused or deferred, and when a deferred card starts. */
export function biteText(answer: BiteAnswer): string {
  if (answer.outcome === "started") return answer.text;
  if (answer.outcome === "refused") return `Refused: ${answer.text}`;
  const when = answer.startsWhen ?? "once nothing holds it";
  const at = answer.startsAt ? ` (expected by ${answer.startsAt})` : "";
  return `Deferred: ${answer.text}\n${answer.card ?? "The card"} waits in the start queue and starts by itself ${when}${at}.`;
}

/** What the running heart says it runs (GET /api/health); rejects when it does not answer. */
export async function readHeartRuns(deps: ControlDeps): Promise<HeartRuns> {
  const res = await deps.fetch(`http://127.0.0.1:${deps.port}/api/health`, {
    headers: { authorization: `Bearer ${deps.token}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`the heart answered ${res.status}`);
  const parsed = HeartRuns.safeParse(await res.json());
  if (!parsed.success) throw new Error("the heart's health report could not be read");
  return parsed.data;
}

/** The error for a CLI token that is not there, naming where its folder came from. */
export function noTokenMessage(
  file: string,
  from: { source: HomeSource; config: string; plist: string },
): string {
  const where: Record<HomeSource, string> = {
    env: "BOROS_HOME in the environment",
    plist: `BOROS_HOME in ${from.plist}`,
    config: `dataDir in ${from.config}`,
    default: "the default data folder",
  };
  return `no CLI token at ${file} (its folder comes from ${where[from.source]}): start the heart once (it creates it)`;
}

export interface RunControlDeps {
  /** Why this environment's BOROS_HOME cannot control the heart, or null; nothing is sent then. */
  homeProblem?: () => string | null;
  /** Reads the CLI token and the port and sends the request; rejects when the heart cannot be reached. */
  send: () => Promise<string>;
  /** The boot step's wait status (readWaitStatus(waitStatusFile())), or null when it is not waiting. */
  waiting: () => WaitStatus | null;
  now?: () => Date;
  /** How long say, reply and retry wait for a restarting heart before they fail (default RESTART_WAIT_MS). */
  restartWaitMs?: number;
  /** Waits between two attempts; tests replace it. */
  sleep?: (ms: number) => Promise<void>;
  /** Told once when the command starts waiting for the heart (default: a line on stderr). */
  progress?: (text: string) => void;
  /** The heart's log files, named when the wait ends without an answer (default: from its installed plist). */
  logs?: () => string;
}

/** What a control command prints, and whether it failed. */
export type ControlOutcome = { ok: true; text: string } | { ok: false; text: string };

/** Commands that wait for a restarting heart (an update restarts it in about a minute) rather than fail at once. */
const WAITING_COMMANDS = new Set(["say", "reply", "retry"]);
export const RESTART_WAIT_MS = 3 * 60_000;
const RETRY_EVERY_MS = 2_000;

/** The error's own code or one of its causes' (fetch wraps the socket error: TypeError("fetch failed") ← ECONNREFUSED). */
function errorCodes(e: unknown): string[] {
  const codes: string[] = [];
  for (let at: unknown = e, depth = 0; typeof at === "object" && at !== null && depth < 5; depth++) {
    const code: unknown = Reflect.get(at, "code");
    if (typeof code === "string") codes.push(code);
    at = Reflect.get(at, "cause");
  }
  return codes;
}

/**
 * Whether the request never reached a heart that can take it: the connection was refused (the heart is between
 * processes) or it answered 502/503. A request cut off after it was sent is not one: it may have been handled, and
 * sending it again could say or retry twice.
 */
export function heartRestarting(e: unknown): boolean {
  return e instanceof HeartRestartingError || errorCodes(e).includes("ECONNREFUSED");
}

/**
 * The socket errors of a connection the heart dropped after the request reached it (undici wraps them in
 * TypeError("fetch failed")): the heart was restarting while it answered.
 */
const CUT_AFTER_SENDING = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED"]);

/** Whether the request reached the heart and its connection was then cut: never an error raised before sending. */
export function cutAfterSending(e: unknown): boolean {
  return !(e instanceof HeartAnswerError) && errorCodes(e).some((code) => CUT_AFTER_SENDING.has(code));
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Runs a control command. When the heart does not answer (no CLI token, no settings, no connection) while the boot
 * step waits for an unmounted volume, it says so instead of the connection error: `boros status` succeeds with it,
 * any other command fails with it. say, reply and retry wait for a restarting heart (connection refused, 502/503)
 * up to restartWaitMs, then fail naming the wait and the heart's logs. An error the heart answered with is always
 * reported as it is.
 */
export async function runControl(command: string, deps: RunControlDeps): Promise<ControlOutcome> {
  const wrongHome = deps.homeProblem?.();
  if (wrongHome) return { ok: false, text: wrongHome };
  const now = () => (deps.now?.() ?? new Date()).getTime();
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const limit = deps.restartWaitMs ?? RESTART_WAIT_MS;
  const started = now();
  let told = false;
  for (;;) {
    try {
      return { ok: true, text: await deps.send() };
    } catch (e) {
      const waiting = e instanceof HeartAnswerError ? null : deps.waiting();
      if (waiting) {
        const text = waitingMessage(waiting, deps.now?.() ?? new Date());
        return command === "status" ? { ok: true, text } : { ok: false, text };
      }
      // A say the heart received and then lost its connection to (it restarted mid-answer): the message is stored and
      // answered after the restart, so say where instead of a bare "fetch failed" (boros#1717). Only a connection cut
      // after the request was sent proves that: an error before it (no CLI token, unreadable settings) is reported.
      if (command === "say" && cutAfterSending(e)) return { ok: true, text: SAY_STORED };
      if (!WAITING_COMMANDS.has(command) || !heartRestarting(e)) return { ok: false, text: messageOf(e) };
      const waited = now() - started;
      if (waited >= limit) {
        const logs = deps.logs?.() ?? heartLogsText(plistPath(homedir()));
        return {
          ok: false,
          text: `the heart did not answer for ${Math.round(waited / 1000)} s (${messageOf(e)}): it may be restarting after an update, or stopped. Nothing was sent; run \`boros ${command}\` again once \`boros status\` answers, and see the heart's logs: ${logs}`,
        };
      }
      if (!told) {
        const progress = deps.progress ?? ((text: string) => process.stderr.write(`${text}\n`));
        progress(`the heart is not answering (restarting?): waiting up to ${Math.round(limit / 1000)} s…`);
        told = true;
      }
      await sleep(Math.min(RETRY_EVERY_MS, limit - waited));
    }
  }
}
