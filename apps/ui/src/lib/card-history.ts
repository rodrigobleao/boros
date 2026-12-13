import { type BoardCard, type Card, CardHistory, ChatMessage, type HistoryAttempt } from "@boros/shared";
import { type ChatRow, groupTools } from "./chat-groups";

export type Request = (method: string, path: string) => Promise<unknown>;

export type CardTab = "details" | "history" | "timeline";

/** The modal opens on History when the user tapped 'Logs', on Details otherwise. */
export const startTab = (logs: boolean): CardTab => (logs ? "history" : "details");

/** The board's 'Logs' button: only for a card a fang or chew session worked on. */
export const showsLogs = (card: Card | BoardCard): boolean => (card as BoardCard).hasRun === true;

/** What a load of something on demand is in. */
export type Load<T> =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "loaded"; data: T }
  | { state: "failed"; error: string };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The card's attempts, newest first (the schema refuses any other order). */
export async function loadHistory(request: Request, project: string, id: string): Promise<HistoryAttempt[]> {
  const history = CardHistory.parse(
    await request("GET", `/api/cards/${encodeURIComponent(project)}/${encodeURIComponent(id)}/history`),
  );
  return history.attempts;
}

/** One session's conversation, as rows with the tool calls grouped. */
export async function loadSessionRows(request: Request, sessionId: string): Promise<ChatRow[]> {
  const messages = ChatMessage.array().parse(
    await request("GET", `/api/sessions/${encodeURIComponent(sessionId)}/messages`),
  );
  return groupTools(messages.map((m) => ({ kind: "stored" as const, message: m })));
}

export const OUTCOME_LABEL: Record<HistoryAttempt["outcome"], string> = {
  running: "Running",
  done: "Done",
  blocked: "Blocked",
  cancelled: "Cancelled",
  returned: "Returned",
  ended: "Ended",
};

/** Keeps one load per key; a key is fetched when first opened, and again only after a failure is retried. */
export class OnDemand<T> {
  private loads = new Map<string, Load<T>>();

  constructor(
    private readonly fetcher: (key: string) => Promise<T>,
    private readonly changed: () => void = () => {},
  ) {}

  get(key: string): Load<T> {
    return this.loads.get(key) ?? { state: "idle" };
  }

  /** Starts the load unless it is under way or done. */
  async open(key: string): Promise<void> {
    if (this.get(key).state === "loading" || this.get(key).state === "loaded") return;
    this.loads.set(key, { state: "loading" });
    this.changed();
    try {
      this.loads.set(key, { state: "loaded", data: await this.fetcher(key) });
    } catch (e) {
      this.loads.set(key, { state: "failed", error: message(e) });
    }
    this.changed();
  }

  /** Tries a failed load again. */
  retry(key: string): Promise<void> {
    if (this.get(key).state === "failed") this.loads.delete(key);
    return this.open(key);
  }
}
