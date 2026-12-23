/** What a test of the feed needs: a client that reads a line as it comes, and a wait that the test holds. */

/** One thing read from a feed: a message with its id and what it carries, or a comment. */
export type Block =
  { readonly kind: "message"; readonly id: string; readonly data: unknown } | { readonly kind: "comment" };

export type Line = {
  readonly response: Response;
  /** The next thing on the line. Nothing, once the line ended. */
  next(): Promise<Block | undefined>;
  /** Goes away, as a client that is closed does. */
  leave(): void;
};

function blockOf(text: string): Block {
  const lines = text.split("\n");
  const fieldOf = (field: string) =>
    lines.find((line) => line.startsWith(`${field}: `))?.slice(field.length + 2);
  const [id, data] = [fieldOf("id"), fieldOf("data")];
  if (id === undefined || data === undefined) {
    if (text !== ":") throw new Error(`The feed sent what is neither a message nor a comment: ${text}`);
    return { kind: "comment" };
  }
  if (lines.length !== 2) throw new Error(`A message of the feed is two lines, and this is not: ${text}`);
  return { kind: "message", id, data: JSON.parse(data) };
}

/** Opens a feed with a real HTTP client and reads it block by block, as a front does with `fetch`. */
export async function follow(url: string, headers: Record<string, string>): Promise<Line> {
  const leaving = new AbortController();
  const response = await fetch(url, { headers, signal: leaving.signal });
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let unread = "";
  return {
    response,
    leave: () => leaving.abort(),
    next: async () => {
      for (;;) {
        const end = unread.indexOf("\n\n");
        if (end >= 0) {
          const block = unread.slice(0, end);
          unread = unread.slice(end + 2);
          return blockOf(block);
        }
        const chunk = await reader?.read();
        if (!chunk || chunk.done) return undefined;
        unread += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

export type HeldPause = {
  /** How long each wait was asked to last, in the order they were asked. */
  readonly asked: number[];
  /** What tells each wait that its feed ended, in the same order. */
  readonly ended: AbortSignal[];
  readonly pause: (ms: number, ended: AbortSignal) => Promise<void>;
  /** Answers once so many waits were asked in all. */
  reached(count: number): Promise<void>;
  /** Lets go every wait that is held now. */
  release(): void;
  /** Lets go the wait of the one feed that is open, and answers once that feed waits again: one turn of it. */
  turn(): Promise<void>;
};

/** A wait that lasts until the test lets it go, so that a test decides when a feed takes each of its turns. */
export function heldPause(): HeldPause {
  const asked: number[] = [];
  const ended: AbortSignal[] = [];
  let held: (() => void)[] = [];
  let watching: (() => void)[] = [];
  const reached = async (count: number) => {
    while (asked.length < count) await new Promise<void>((resolve) => watching.push(resolve));
  };
  const release = () => {
    const letGo = held;
    held = [];
    for (const go of letGo) go();
  };
  return {
    asked,
    ended,
    pause: (ms, signal) =>
      new Promise<void>((resolve) => {
        asked.push(ms);
        ended.push(signal);
        held.push(resolve);
        const told = watching;
        watching = [];
        for (const tell of told) tell();
      }),
    reached,
    release,
    turn: () => {
      const next = asked.length + 1;
      release();
      return reached(next);
    },
  };
}
