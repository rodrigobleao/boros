import { afterEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown) => void;

async function load(windows: number, precache: () => Promise<void> = async () => {}) {
  const handlers = new Map<string, Handler>();
  const posted: unknown[] = [];
  const cached = new Map<string, string>([["/", "shell"]]);
  vi.stubGlobal("self", {
    addEventListener: (type: string, h: Handler) => handlers.set(type, h),
    location: { origin: "https://boros.test" },
    clients: {
      claim: async () => {},
      matchAll: async () =>
        Array.from({ length: windows }, () => ({ postMessage: (m: unknown) => posted.push(m) })),
    },
  });
  vi.stubGlobal("caches", {
    open: async () => ({ addAll: precache }),
    match: async (k: string | { url: string }) =>
      cached.get(typeof k === "string" ? k : new URL(k.url).pathname),
  });
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("offline");
  });
  await import("./sw");
  return { handlers, posted };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the service worker", () => {
  it("answers a page from the cached shell while the heart is unreachable", async () => {
    const t = await load(0);
    let answer: Promise<Response> | undefined;
    t.handlers.get("fetch")?.({
      request: { method: "GET", mode: "navigate", url: "https://boros.test/p/app" },
      respondWith: (p: Promise<Response>) => {
        answer = p;
      },
    });
    expect(await answer).toBe("shell");
  });

  it("fails the install when the shell cannot be cached, instead of activating without it", async () => {
    const t = await load(0, async () => {
      throw new TypeError("network");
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
    const t = await load(0);
    const respondWith = vi.fn();
    t.handlers.get("fetch")?.({
      request: { method: "GET", mode: "cors", url: "https://boros.test/api/state" },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("asks an open window to send the ideas on a Background Sync", async () => {
    const t = await load(1);
    let work: Promise<unknown> | undefined;
    t.handlers.get("sync")?.({
      tag: "boros-ideas",
      waitUntil: (p: Promise<unknown>) => {
        work = p;
      },
    });
    await work;
    expect(t.posted).toEqual([{ type: "boros-ideas" }]);
  });
});
