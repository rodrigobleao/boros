import type { ServerMessage, Watch } from "@boros/shared";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyWatches,
  goalLine,
  pinnedFor,
  takeWatches,
  watchesKey,
  watchesQuery,
  watchHeading,
} from "./watches";

const goal = (over: Partial<Watch> = {}): Watch => ({
  id: "g",
  kind: "goal",
  project: "app",
  session: "s1",
  title: "ship",
  condition: { type: "cards_done", cards: ["a#1"] },
  createdAt: "2026-01-01T00:00:00Z",
  expiresAt: null,
  items: [],
  ...over,
});

const opened: Array<() => void> = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

/** A chat of `app` that is open: it asks the heart (`heart.list`) for the project's watches, as PinnedWatches does. */
function openChat(qc: QueryClient, heart: { list: Watch[] }) {
  const asked = vi.fn(async () => heart.list);
  const observer = new QueryObserver(qc, watchesQuery("app", asked));
  opened.push(observer.subscribe(() => {}));
  const pinned = () => pinnedFor(observer.getCurrentResult().data ?? [], "s1");
  return { asked, pinned };
}

describe("a chat that is opened again", () => {
  it("asks the heart for its pinned goals on a first visit, with no message from the heart", async () => {
    const chat = openChat(new QueryClient(), { list: [goal()] });
    await vi.waitFor(() => expect(chat.pinned()).toHaveLength(1));
    expect(chat.asked).toHaveBeenCalledTimes(1);
  });

  it("asks again when it is reopened, and drops a goal that ended while it was closed", async () => {
    const qc = new QueryClient();
    const heart = { list: [goal()] };
    const first = openChat(qc, heart);
    await vi.waitFor(() => expect(first.pinned()).toHaveLength(1));
    for (const close of opened.splice(0)) close();
    heart.list = [];
    const second = openChat(qc, heart);
    await vi.waitFor(() => expect(second.pinned()).toEqual([]));
  });

  it("asks again after a reconnect, and replaces a stale checklist also with an empty one", async () => {
    const qc = new QueryClient();
    const heart = { list: [goal({ title: "old" })] };
    const chat = openChat(qc, heart);
    await vi.waitFor(() => expect(chat.pinned()[0]?.title).toBe("old"));
    // The goal ended while the socket was down: no watches.updated reached this client.
    heart.list = [];
    // What lib/live.ts does when the socket opens again after a drop.
    await qc.invalidateQueries();
    expect(chat.asked).toHaveBeenCalledTimes(2);
    expect(chat.pinned()).toEqual([]);
  });
});

describe("a reconnect while the first snapshot is still in flight", () => {
  it("asks again and drops a goal that ended during the outage, with no live update", async () => {
    const qc = new QueryClient();
    const heart = { list: [goal()] };
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const asked = vi.fn(async () => {
      // The heart answers at once; only the first answer is slow to arrive.
      const answer = heart.list;
      if (asked.mock.calls.length === 1) await gate;
      return answer;
    });
    const observer = new QueryObserver(qc, watchesQuery("app", asked));
    opened.push(observer.subscribe(() => {}));
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    // The goal ended while the socket was down: its watches.updated reached nobody.
    heart.list = [];
    // What lib/live.ts does when the socket opens again; react-query keeps the first request, which has no data yet.
    const refetch = qc.invalidateQueries();
    release();
    await refetch;
    await vi.waitFor(() => expect(qc.getQueryState(watchesKey("app"))?.fetchStatus).toBe("idle"));
    expect(asked).toHaveBeenCalledTimes(2);
    expect(pinnedFor(observer.getCurrentResult().data ?? [goal()], "s1")).toEqual([]);
  });

  it("asks a third time when the connection drops again while the second snapshot is in flight", async () => {
    const qc = new QueryClient();
    const heart = { list: [goal()] };
    const gates: Array<() => void> = [];
    const asked = vi.fn(async () => {
      // The heart answers at once with what it holds then; each answer is slow to arrive.
      const answer = heart.list;
      await new Promise<void>((r) => gates.push(r));
      return answer;
    });
    const observer = new QueryObserver(qc, watchesQuery("app", asked));
    opened.push(observer.subscribe(() => {}));
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    // The first reconnect, while the first snapshot is in flight: the snapshot is asked again.
    const first = qc.invalidateQueries();
    gates[0]?.();
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    // The goal ends during a second outage, after the second snapshot was read: nobody hears its watches.updated.
    heart.list = [];
    const second = qc.invalidateQueries();
    gates[1]?.();
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(3));
    gates[2]?.();
    await Promise.all([first, second]);
    await vi.waitFor(() => expect(qc.getQueryState(watchesKey("app"))?.fetchStatus).toBe("idle"));
    expect(asked).toHaveBeenCalledTimes(3);
    expect(pinnedFor(observer.getCurrentResult().data ?? [goal()], "s1")).toEqual([]);
  });
});

describe("the heart's answer", () => {
  it("is refused when it is not a list of watches, instead of reaching the checklist", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ items: "x" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      await expect(qc.fetchQuery(watchesQuery("app"))).rejects.toThrow("could not be read");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the heart's watches.updated", () => {
  it("replaces the project's list in an open chat without asking again", async () => {
    const qc = new QueryClient();
    const chat = openChat(qc, { list: [goal({ title: "old" })] });
    await vi.waitFor(() => expect(chat.pinned()).toHaveLength(1));
    expect(
      applyWatches(qc, { type: "watches.updated", project: "app", watches: [goal({ title: "new" })] }),
    ).toBe(true);
    expect(chat.pinned()[0]?.title).toBe("new");
    applyWatches(qc, { type: "watches.updated", project: "other", watches: [] });
    expect(chat.pinned()).toHaveLength(1);
    expect(applyWatches(qc, { type: "error", message: "x" })).toBe(false);
    expect(chat.asked).toHaveBeenCalledTimes(1);
  });
});

describe("a snapshot that resolves after a live update", () => {
  /** A chat whose snapshot answer is held until `release` is called. */
  function slowChat(qc: QueryClient, list: Watch[]) {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const observer = new QueryObserver(
      qc,
      watchesQuery("app", async () => {
        await gate;
        return list;
      }),
    );
    opened.push(observer.subscribe(() => {}));
    return { release, data: () => observer.getCurrentResult().data };
  }

  it("does not bring back a goal the live update already removed", async () => {
    const qc = new QueryClient();
    const chat = slowChat(qc, [goal()]);
    applyWatches(qc, { type: "watches.updated", project: "app", watches: [] });
    chat.release();
    await qc.getQueryCache().find({ queryKey: watchesKey("app") })?.promise;
    await vi.waitFor(() => expect(qc.getQueryState(watchesKey("app"))?.fetchStatus).toBe("idle"));
    expect(chat.data()).toEqual([]);
  });

  it("does not bring back a watch the live update already removed", async () => {
    const qc = new QueryClient();
    const w = goal({ id: "w", kind: "watch" });
    const chat = slowChat(qc, [w]);
    applyWatches(qc, { type: "watches.updated", project: "app", watches: [] });
    chat.release();
    await vi.waitFor(() => expect(qc.getQueryState(watchesKey("app"))?.fetchStatus).toBe("idle"));
    expect(chat.data()).toEqual([]);
  });

  it("keeps the live list after a reconnect refetch that began before it", async () => {
    const qc = new QueryClient();
    const heart = { list: [goal()] };
    const first = openChat(qc, heart);
    await vi.waitFor(() => expect(first.pinned()).toHaveLength(1));
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    first.asked.mockImplementation(async () => {
      await gate;
      return heart.list;
    });
    const refetch = qc.invalidateQueries();
    applyWatches(qc, { type: "watches.updated", project: "app", watches: [] });
    release();
    await refetch;
    expect(first.pinned()).toEqual([]);
  });
});

describe("a goal that ends while the chat's messages are still being read", () => {
  const line = {
    id: "m1",
    sessionId: "s1",
    role: "system",
    text: 'Goal "ship" done in 2 h.',
    at: "2026-01-01",
  };

  /** An open chat whose first messages answer is held; the heart answers with what the chat holds then. */
  function loadingChat(qc: QueryClient, heart: { messages: unknown[] }) {
    const gates: Array<() => void> = [];
    const asked = vi.fn(async () => {
      const answer = heart.messages;
      await new Promise<void>((r) => gates.push(r));
      return answer;
    });
    const observer = new QueryObserver(qc, { queryKey: ["messages", "s1"], queryFn: asked });
    opened.push(observer.subscribe(() => {}));
    return { asked, gates, messages: () => observer.getCurrentResult().data };
  }

  it("reads the messages again, so the pin leaves a chat that shows the ending line", async () => {
    const qc = new QueryClient();
    const heart = { messages: [] as unknown[] };
    const chat = loadingChat(qc, heart);
    qc.setQueryData(watchesKey("app"), [goal()]);
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(1));
    // The goal ends: the heart writes its line (too late for the answer on its way) and sends the empty list.
    heart.messages = [line];
    const taken = takeWatches(qc, { type: "watches.updated", project: "app", watches: [] }, "app", "s1");
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(2));
    for (const open of chat.gates) open();
    await taken;
    await vi.waitFor(() => expect(chat.messages()).toEqual([line]));
    expect(pinnedFor(qc.getQueryData<Watch[]>(watchesKey("app")) ?? [goal()], "s1")).toEqual([]);
  });

  it("reads the messages once more for a second goal that ends while the first reload is on its way", async () => {
    const qc = new QueryClient();
    const second = { ...line, id: "m2", text: 'Goal "next" done in 3 h.' };
    const heart = { messages: [] as unknown[] };
    const chat = loadingChat(qc, heart);
    qc.setQueryData(watchesKey("app"), [goal(), goal({ id: "h", title: "next" })]);
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(1));
    heart.messages = [line];
    const first = takeWatches(
      qc,
      { type: "watches.updated", project: "app", watches: [goal({ id: "h", title: "next" })] },
      "app",
      "s1",
    );
    // The reload's answer is read here, holding the first line only.
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(2));
    // The second goal ends before that answer arrives: its line is not in it, and no live line reaches the chat.
    heart.messages = [line, second];
    const later = takeWatches(qc, { type: "watches.updated", project: "app", watches: [] }, "app", "s1");
    for (const open of chat.gates.splice(0)) open();
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(3));
    for (const open of chat.gates.splice(0)) open();
    await Promise.all([first, later]);
    expect(chat.messages()).toEqual([line, second]);
    expect(qc.getQueryData<Watch[]>(watchesKey("app"))).toEqual([]);
  });

  it("reads the messages again for a line that arrives after the list that dropped its goal", async () => {
    const qc = new QueryClient();
    const heart = { messages: [] as unknown[] };
    const chat = loadingChat(qc, heart);
    qc.setQueryData(watchesKey("app"), [goal()]);
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(1));
    // The list first (the line waits for a delivery): the reload it starts reads the messages before the line.
    const listed = takeWatches(qc, { type: "watches.updated", project: "app", watches: [] }, "app", "s1");
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(2));
    // Then the line, live, to a chat whose list is not loaded: lib/live.ts drops it, so it is asked for.
    heart.messages = [line];
    const told = takeWatches(
      qc,
      { type: "chat.message", message: line as Extract<ServerMessage, { type: "chat.message" }>["message"] },
      "app",
      "s1",
    );
    for (const open of chat.gates.splice(0)) open();
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(3));
    for (const open of chat.gates.splice(0)) open();
    await Promise.all([listed, told]);
    expect(chat.messages()).toEqual([line]);
  });

  it("asks nothing again of a chat whose messages are loaded, nor for another project's list", async () => {
    const qc = new QueryClient();
    const chat = loadingChat(qc, { messages: [] });
    await vi.waitFor(() => expect(chat.asked).toHaveBeenCalledTimes(1));
    await takeWatches(qc, { type: "watches.updated", project: "other", watches: [] }, "app", "s1");
    expect(chat.asked).toHaveBeenCalledTimes(1);
    chat.gates[0]?.();
    await vi.waitFor(() => expect(chat.messages()).toEqual([]));
    await takeWatches(qc, { type: "watches.updated", project: "app", watches: [] }, "app", "s1");
    expect(chat.asked).toHaveBeenCalledTimes(1);
  });
});

describe("a pinned goal", () => {
  it("lists a card with its state and why it waits", () => {
    expect(goalLine({ card: "a#1", title: "T", status: "blocked", waiting: "needs an answer" })).toBe(
      "! a#1 T — blocked (needs an answer)",
    );
    expect(goalLine({ card: "a#2", title: "U", status: "done", waiting: null })).toBe("✓ a#2 U — done");
  });

  it("is headed by its title while it waits", () => {
    expect(watchHeading(goal())).toBe("Goal: ship");
    expect(watchHeading(goal({ kind: "watch", title: "three merged" }))).toBe("Watching: three merged");
  });

  it("pins only the chat's own", () => {
    expect(pinnedFor([goal(), goal({ id: "h", session: "s2" })], "s1")).toHaveLength(1);
  });
});
