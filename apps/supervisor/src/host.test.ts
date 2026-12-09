import { describe, expect, it } from "vitest";
import { type RemoteItem, SupervisorClient } from "./client";
import { type HeartTools, type HostedAgent, type HostedRuntime, SupervisorHost } from "./host";
import { memoryLink, PROTOCOL_VERSION } from "./protocol";

/** A runtime whose sessions emit what the test tells them to. */
class FakeRuntime implements HostedRuntime {
  agents: Array<{
    options: unknown;
    tools: HeartTools;
    sent: string[];
    emit(e: unknown): void;
    end(): void;
    closed: boolean;
  }> = [];

  start(options: unknown, tools: HeartTools): HostedAgent {
    const queue: unknown[] = [];
    const waiters: Array<(r: IteratorResult<unknown>) => void> = [];
    let done = false;
    const agent = {
      options,
      tools,
      sent: [] as string[],
      closed: false,
      emit: (e: unknown) => {
        const w = waiters.shift();
        if (w) w({ value: e, done: false });
        else queue.push(e);
      },
      end: () => {
        done = true;
        for (const w of waiters.splice(0)) w({ value: undefined, done: true });
      },
    };
    this.agents.push(agent);
    return {
      send: (text) => agent.sent.push(text),
      interrupt: async () => {},
      close: () => {
        agent.closed = true;
        agent.end();
      },
      events: {
        [Symbol.asyncIterator]: () => ({
          next: () => {
            const v = queue.shift();
            if (v !== undefined) return Promise.resolve({ value: v, done: false });
            if (done) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve) => waiters.push(resolve));
          },
        }),
      },
    };
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5));

function setup(opts: { protocol?: number; onShutdown?: () => void } = {}) {
  const runtime = new FakeRuntime();
  const host = new SupervisorHost({ runtimes: { fake: runtime }, version: "test", pid: 1, ...opts });
  const heart = (protocols?: { oldest: number; newest: number }) => {
    const { host: hostEnd, client } = memoryLink();
    host.connect(hostEnd);
    return new SupervisorClient(client, protocols);
  };
  return { runtime, host, heart };
}

/**
 * Read `n` items, as the heart does: asking for the next one acknowledges the one before. With `handled` the last one
 * is acknowledged too (the heart went on reading).
 */
async function take(items: AsyncIterable<RemoteItem>, n: number, handled = true): Promise<RemoteItem[]> {
  const out: RemoteItem[] = [];
  const it = items[Symbol.asyncIterator]();
  while (out.length < n) {
    const r = await it.next();
    if (r.done) break;
    out.push(r.value);
  }
  if (handled) void it.next();
  return out;
}

describe("SupervisorHost", () => {
  it("keeps a session running after its heart disconnects and replays what it missed", async () => {
    const { runtime, host, heart } = setup();
    const first = heart();
    const session = first.start("s1", "fake", { model: "m" });
    await tick();
    session.send("hello");
    await tick();
    const agent = runtime.agents[0];
    expect(agent?.options).toEqual({ model: "m" });
    expect(agent?.sent).toEqual(["hello"]);
    agent?.emit({ type: "text", text: "before" });
    expect(await take(session.items, 1)).toEqual([
      { kind: "event", seq: 1, event: { type: "text", text: "before" } },
    ]);

    first.close();
    await tick();
    agent?.emit({ type: "text", text: "while away" });
    agent?.emit({ type: "result" });
    await tick();
    expect(host.list()).toMatchObject([{ sessionId: "s1", ended: false, seq: 3 }]);

    const second = heart();
    const back = second.attach("s1");
    const replayed = await take(back.items, 2);
    expect(replayed.map((i) => (i.kind === "event" ? i.event : i))).toEqual([
      { type: "text", text: "while away" },
      { type: "result" },
    ]);
    back.send("next");
    await tick();
    expect(agent?.sent).toEqual(["hello", "next"]);
  });

  it("replays only what the heart has not acknowledged", async () => {
    const { runtime, heart } = setup();
    const first = heart();
    const session = first.start("s1", "fake", {});
    await tick();
    runtime.agents[0]?.emit("a");
    runtime.agents[0]?.emit("b");
    // "a" was handled (the heart asked for "b" after it); "b" was received but never handled.
    await take(session.items, 2, false);
    first.close();
    await tick();
    const again = await take(heart().attach("s1").items, 1);
    expect(again).toEqual([{ kind: "event", seq: 2, event: "b" }]);
  });

  it("drops a session whose end the heart has stored", async () => {
    const { runtime, host, heart } = setup();
    const session = heart().start("s1", "fake", {});
    await tick();
    runtime.agents[0]?.end();
    const items: RemoteItem[] = [];
    for await (const item of session.items) items.push(item);
    expect(items).toEqual([{ kind: "end", seq: 1 }]);
    await tick();
    expect(host.list()).toEqual([]);
  });

  it("closes a session the heart ends", async () => {
    const { runtime, host, heart } = setup();
    const session = heart().start("s1", "fake", {});
    await tick();
    session.close();
    await tick();
    expect(runtime.agents[0]?.closed).toBe(true);
    expect(host.list()).toEqual([]);
  });

  it("reports a runtime it does not have on the session's stream", async () => {
    const { heart } = setup();
    const session = heart().start("s1", "nope", {});
    expect(await take(session.items, 1)).toEqual([
      { kind: "failed", message: 'runtime "nope" is not available in the supervisor' },
    ]);
  });

  it("lists its sessions to a heart that says hello", async () => {
    const { heart } = setup();
    const client = heart();
    client.start("s1", "fake", {});
    await tick();
    expect(await heart().hello()).toEqual({
      pid: 1,
      version: "test",
      protocol: PROTOCOL_VERSION,
      sessions: [{ sessionId: "s1", runtime: "fake", ended: false, acked: 0, seq: 0 }],
    });
  });

  it("stops every session and itself when told to shut down", async () => {
    let shutdowns = 0;
    const { runtime, host, heart } = setup({ onShutdown: () => shutdowns++ });
    const client = heart();
    client.start("s1", "fake", {});
    await tick();
    const lost: string[][] = [];
    client.onLost((ids) => lost.push(ids));
    await client.shutdown();
    await tick();
    expect(shutdowns).toBe(1);
    expect(runtime.agents[0]?.closed).toBe(true);
    expect(host.list()).toEqual([]);
    // The heart asked for it: nothing is reported lost.
    expect(lost).toEqual([]);
  });

  it("tells the heart its sessions are lost when the supervisor goes away", async () => {
    const { host, heart } = setup();
    const client = heart();
    const session = client.start("s1", "fake", {});
    await tick();
    const lost: string[][] = [];
    client.onLost((ids) => lost.push(ids));
    host.stop();
    await tick();
    expect(lost).toEqual([["s1"]]);
    expect(await take(session.items, 1)).toEqual([]);
    expect(client.isClosed).toBe(true);
  });

  it("loses nothing when the heart itself disconnects", async () => {
    const { heart } = setup();
    const client = heart();
    client.start("s1", "fake", {});
    const lost: string[][] = [];
    client.onLost((ids) => lost.push(ids));
    client.close();
    await tick();
    expect(lost).toEqual([]);
  });
});

describe("the heart's tools, called by a supervised session", () => {
  it("relays a session's tool call to the heart that started it and hands back its answer", async () => {
    const { runtime, heart } = setup();
    const calls: Array<{ tool: string; input: unknown }> = [];
    heart().start("s1", "fake", {}, async (tool, input) => {
      calls.push({ tool, input });
      return `answer of ${tool}`;
    });
    await tick();
    const answer = await runtime.agents[0]?.tools.call("inspect_cards", { status: "ready" });
    expect(answer).toBe("answer of inspect_cards");
    expect(calls).toEqual([{ tool: "inspect_cards", input: { status: "ready" } }]);
  });

  it("sends a call the previous heart left unanswered to the next heart that attaches", async () => {
    const { runtime, heart } = setup();
    const first = heart();
    let asked = 0;
    first.start("s1", "fake", {}, () => {
      asked++;
      return new Promise<string>(() => {});
    });
    await tick();
    const answer = runtime.agents[0]?.tools.call("inspect_cards", {});
    await tick();
    expect(asked).toBe(1);

    first.close();
    await tick();
    heart().attach("s1", async (tool) => `the next heart answers ${tool}`);
    expect(await answer).toBe("the next heart answers inspect_cards");
  });

  it("answers a call of a session whose heart has no tools for it, so the agent is told", async () => {
    const { runtime, heart } = setup();
    heart().start("s1", "fake", {});
    await tick();
    expect(await runtime.agents[0]?.tools.call("inspect_cards", {})).toBe(
      "inspect_cards is not available to this session.",
    );
  });

  it("answers a pending call when the session is closed, so the runtime never waits forever", async () => {
    const { runtime, heart } = setup();
    const session = heart().start("s1", "fake", {}, () => new Promise<string>(() => {}));
    await tick();
    const answer = runtime.agents[0]?.tools.call("inspect_cards", {});
    await tick();
    session.close();
    expect(await answer).toBe("inspect_cards failed: the session ended.");
  });
});

describe("the heart<->supervisor protocol version", () => {
  it("lets a heart one protocol version ahead attach to an older supervisor, speaking the supervisor's version", async () => {
    const { runtime, heart } = setup({ protocol: 1 });
    const older = heart();
    older.start("s1", "fake", {});
    await tick();

    const ahead = heart({ oldest: 1, newest: 2 });
    expect((await ahead.hello()).sessions.map((s) => s.sessionId)).toEqual(["s1"]);
    expect(ahead.protocol).toBe(1);
    const session = ahead.attach("s1");
    runtime.agents[0]?.emit({ type: "text", text: "still running" });
    expect(await take(session.items, 1)).toEqual([
      { kind: "event", seq: 1, event: { type: "text", text: "still running" } },
    ]);
  });

  it("refuses a supervisor whose protocol the heart no longer speaks", async () => {
    const { heart } = setup({ protocol: 1 });
    const client = heart({ oldest: 2, newest: 3 });
    await expect(client.hello()).rejects.toThrow(
      "the session supervisor speaks protocol 1; this heart speaks 2 to 3",
    );
    expect(client.protocol).toBeNull();
  });

  it("refuses a supervisor newer than the heart", async () => {
    const { heart } = setup({ protocol: 3 });
    await expect(heart({ oldest: 1, newest: 2 }).hello()).rejects.toThrow("speaks protocol 3");
  });
});
