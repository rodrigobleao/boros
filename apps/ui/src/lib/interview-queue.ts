import { type BacklogLane, type ChatMode, InterviewQueueView } from "@boros/shared";

export interface InterviewQueueDeps {
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
}

/** Where a project's `lick all` queue lives (ADR 0030). */
export function interviewsPath(project: string): string {
  return `/api/projects/${encodeURIComponent(project)}/interviews`;
}

/** Whether the board shows the Interviews panel: a lick all is running or a card is in an interview (UI-47). */
export function showsInterviews(view: InterviewQueueView | null): boolean {
  return view !== null && (view.state === "running" || view.entries.length > 0);
}

/** The queue as the board shows it: interviews with a chat, then the next cards, at most `next` of them. */
export function queueSections(
  view: InterviewQueueView | null,
  next = 5,
): {
  chats: InterviewQueueView["entries"];
  upcoming: InterviewQueueView["entries"];
  more: number;
} {
  const entries = view?.entries ?? [];
  const chats = entries.filter((e) => e.state !== "queued");
  const queued = entries.filter((e) => e.state === "queued");
  return { chats, upcoming: queued.slice(0, next), more: Math.max(0, queued.length - next) };
}

/** One line about the queue: how many are open, waiting and queued, and why it holds if it does. */
export function queueSummary(view: InterviewQueueView): string {
  const count = (state: string) => view.entries.filter((e) => e.state === state).length;
  const parts = [
    `${count("open")} of ${view.maxParallel} open`,
    count("waiting") > 0 ? `${count("waiting")} waiting for you` : null,
    `${count("queued")} queued`,
    view.mode,
    view.state === "stopping" ? "stopping: no new interview opens" : null,
    view.held ? `holding: ${view.held}` : null,
  ];
  return parts.filter((p) => p !== null).join(" · ");
}

/** `lick all` over a lane of the backlog; resolves to the heart's reply. */
export async function startLickAll(
  project: string,
  lane: BacklogLane,
  deps: InterviewQueueDeps,
): Promise<string> {
  const res = await deps.request("POST", interviewsPath(project), { lane });
  return replyOf(res);
}

/** `lick stop`: no new interview opens; the queue ends with the open ones. */
export async function stopLickAll(project: string, deps: InterviewQueueDeps): Promise<string> {
  return replyOf(await deps.request("POST", `${interviewsPath(project)}/stop`));
}

/** Switch the whole queue, its open interviews included, to a mode. */
export async function setQueueMode(
  project: string,
  mode: ChatMode,
  deps: InterviewQueueDeps,
): Promise<InterviewQueueView> {
  return InterviewQueueView.parse(await deps.request("POST", `${interviewsPath(project)}/mode`, { mode }));
}

/** Skip a card (to the end once, out the second time) or drop it (its chat is archived). */
export async function actOnInterview(
  project: string,
  card: string,
  verb: "skip" | "drop",
  deps: InterviewQueueDeps,
): Promise<InterviewQueueView | null> {
  const res = await deps.request("POST", `${interviewsPath(project)}/${encodeURIComponent(card)}/${verb}`);
  return InterviewQueueView.nullable().parse(res);
}

function replyOf(res: unknown): string {
  const reply = typeof res === "object" && res !== null ? Reflect.get(res, "reply") : undefined;
  return typeof reply === "string" ? reply : "";
}
