import { afterEach, describe, expect, it, vi } from "vitest";
import { closeBreaker, fetchBreaker } from "./api";

const OPEN = {
  state: "open",
  cause: "main is red",
  openedAt: "2026-12-18T21:00:00.000Z",
  halfOpenAt: "2026-12-18T21:30:00.000Z",
  trial: null,
};
const CLOSED = { state: "closed", cause: null, openedAt: null, halfOpenAt: null, trial: null };
const state = (breaker: unknown) => ({
  global: null,
  projects: [
    { project: "app", kill: null, breaker },
    { project: "web", kill: null, breaker: OPEN },
  ],
});

afterEach(() => vi.unstubAllGlobals());

describe("the breaker API", () => {
  it("reads a project's breaker from GET /api/safety", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(state(CLOSED))));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchBreaker("web")).toEqual(OPEN);
    expect(fetch).toHaveBeenCalledWith("/api/safety", expect.objectContaining({ method: "GET" }));
  });

  it("closes a project's breaker with POST /api/safety/breakers/:project/close and returns it as left", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ reply: "closed", safety: state(CLOSED) })));
    vi.stubGlobal("fetch", fetch);
    expect(await closeBreaker("app")).toEqual(CLOSED);
    expect(fetch).toHaveBeenCalledWith(
      "/api/safety/breakers/app/close",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("refuses an answer that is not a safety state", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ reply: "closed", safety: { nope: 1 } })),
    );
    await expect(closeBreaker("app")).rejects.toThrow();
  });
});
