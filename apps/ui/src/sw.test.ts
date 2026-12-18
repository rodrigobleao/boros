import { afterEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown) => void;

type Port = { postMessage: (m: unknown) => void };

async function load(
  opts: {
    /** What each open window answers to the worker's request to send the ideas. */
    windows?: { sent: boolean }[];
    precache?: () => Promise<void>;
    /** What the network answers; by default the heart cannot be reached. */
    network?: () => Promise<unknown>;
  } = {},
) {
  const handlers = new Map<string, Handler>();
  const posted: unknown[] = [];
  const cached = new Map<string, string>([["/", "shell"]]);
  vi.stubGlobal("self", {
    addEventListener: (type: string, h: Handler) => handlers.set(type, h),
    location: { origin: "https://boros.test" },
    clients: {
      claim: async () => {},
      matchAll: async () =>
        (opts.windows ?? []).map((w) => ({
          postMessage: (m: unknown, ports: Port[]) => {
            posted.push(m);
            ports[0]?.postMessage({ sent: w.sent });
          },
        })),
    },
  });
  vi.stubGlobal("caches", {
    open: async () => ({ addAll: opts.precache ?? (async () => {}) }),
    match: async (k: string | { url: string }) =>
      cached.get(typeof k === "string" ? k : new URL(k.url).pathname),
  });
  vi.stubGlobal(
    "fetch",
    opts.network ??
      (async () => {
        throw new TypeError("offline");
      }),
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await import("./sw");
  return { handlers, posted };
}

function navigate(t: { handlers: Map<string, Handler> }): Promise<unknown> | undefined {
  let answer: Promise<unknown> | undefined;
  t.handlers.get("fetch")?.({
    request: { method: "GET", mode: "navigate", url: "https://boros.test/idea" },
    respondWith: (p: Promise<unknown>) => {
      answer = p;
    },
  });
  return answer;
}

function sync(t: { handlers: Map<string, Handler> }): Promise<unknown> | undefined {
  let work: Promise<unknown> | undefined;
  t.handlers.get("sync")?.({
    tag: "boros-ideas",
    waitUntil: (p: Promise<unknown>) => {
      work = p;
    },
  });
  return work;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the service worker", () => {
  it("answers a page from the cached shell while the heart is unreachable", async () => {
    expect(await navigate(await load())).toBe("shell");
  });

  it("answers a page from the cached shell when a gateway answers 502 for the heart", async () => {
    const t = await load({ network: async () => ({ status: 502 }) });
    expect(await navigate(t)).toBe("shell");
  });

  it("answers a page with the heart's own answer when the heart is there", async () => {
    const page = { status: 200 };
    const t = await load({ network: async () => page });
    expect(await navigate(t)).toBe(page);
  });

  it("fails the install when the shell cannot be cached, instead of activating without it", async () => {
    const t = await load({
      precache: async () => {
        throw new TypeError("network");
      },
    });
    let work: Promise<unknown> | undefined;
    t.handlers.get("install")?.({
      waitUntil: (p: Promise<unknown>) => {
        work = p;
      },
    });
    await expect(work).rejects.toThrow("network");
  });

  it("leaves the API to the network", async () => {
    const t = await load();
    const respondWith = vi.fn();
    t.handlers.get("fetch")?.({
      request: { method: "GET", mode: "cors", url: "https://boros.test/api/state" },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("ends a Background Sync once an open window says the ideas are with the heart", async () => {
    const t = await load({ windows: [{ sent: true }] });
    await expect(sync(t)).resolves.toBeUndefined();
    expect(t.posted).toEqual([{ type: "boros-ideas" }]);
  });

  it("fails a Background Sync, to be tried again, while the window still holds unsent ideas", async () => {
    const t = await load({ windows: [{ sent: false }] });
    await expect(sync(t)).rejects.toThrow("still waiting");
  });

  it("fails a Background Sync, to be tried again, while no window is open", async () => {
    await expect(sync(await load())).rejects.toThrow("no window");
  });
});
