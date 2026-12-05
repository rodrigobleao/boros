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
  "boros say <project|global> <text>  write to the boros chat; prints its answer",
  "boros reply <project> <card> <text>  answer a card's fang",
  "boros retry <project> <card> [reason]  run a blocked card again",
].join("\n");

const COMMANDS: Record<string, string> = { status: "rattle", eat: "eat", bite: "bite", bask: "bask" };

/** The request for a control command line, or null when it is unknown or incomplete. */
export function controlRequest(argv: string[]): ControlRequest | null {
  const [cmd, project, ...rest] = argv;
  if (!cmd || !project) return null;
  const command = COMMANDS[cmd];
  if (command) {
    const arg = rest[0];
    return { path: "/api/cli/command", body: { project, command, ...(arg ? { arg } : {}) } };
  }
  if (cmd === "say") {
    const text = rest.join(" ").trim();
    return text
      ? { path: "/api/cli/say", body: { project: project === "global" ? null : project, text } }
      : null;
  }
  const [card, ...words] = rest;
  if (!card) return null;
  const text = words.join(" ").trim();
  if (cmd === "reply") return text ? { path: "/api/cli/reply", body: { project, card, text } } : null;
  if (cmd === "retry")
    return { path: "/api/cli/retry", body: { project, card, ...(text ? { reason: text } : {}) } };
  return null;
}

export interface ControlDeps {
  token: string;
  port: number;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

/** Send a control request to the heart on this Mac; resolves to its reply, rejects with its error. */
export async function sendControl(deps: ControlDeps, request: ControlRequest): Promise<string> {
  const res = await deps.fetch(`http://127.0.0.1:${deps.port}${request.path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${deps.token}`, "content-type": "application/json" },
    body: JSON.stringify(request.body),
  });
  const data: unknown = await res.json().catch(() => null);
  const field = (key: string): string => {
    const value: unknown = typeof data === "object" && data !== null ? Reflect.get(data, key) : undefined;
    return typeof value === "string" ? value : "";
  };
  if (!res.ok) throw new Error(field("error") || `the heart answered ${res.status}`);
  return field("reply") || "ok";
}
