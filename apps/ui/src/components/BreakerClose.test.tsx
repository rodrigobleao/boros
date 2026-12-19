import type { BreakerView } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { jsxDEV } from "react/jsx-dev-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchBreaker } from "../lib/api";
import { BreakerClose } from "./BreakerClose";

// Every element rendered is recorded, so a test can tap a rendered button's own onClick without a DOM.
vi.mock("react/jsx-dev-runtime", { spy: true });

const HALF_OPEN: BreakerView = {
  state: "half_open",
  cause: "main is red",
  openedAt: "2026-12-18T21:00:00.000Z",
  halfOpenAt: "2026-12-18T21:00:00.000Z",
  trial: "APP-12",
};
const CLOSED: BreakerView = { state: "closed", cause: null, openedAt: null, halfOpenAt: null, trial: null };

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

function render(project: string): string {
  vi.mocked(jsxDEV).mockClear();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <BreakerClose project={project} />
    </QueryClientProvider>,
  );
}

/** Tap the rendered button whose text is `name`, through its own onClick. */
function tap(name: string): void {
  for (const [tag, props] of vi.mocked(jsxDEV).mock.calls) {
    if (tag !== "button" || !props || typeof props !== "object" || !("children" in props)) continue;
    if (props.children !== name) continue;
    if (!("onClick" in props) || typeof props.onClick !== "function") throw new Error(`Cannot tap ${name}`);
    props.onClick();
    return;
  }
  throw new Error(`No button ${name}`);
}

const closedAnswer = (project: string) =>
  new Response(
    JSON.stringify({
      reply: `The circuit breaker of ${project} is closed: its cards start again.`,
      safety: { global: null, projects: [{ project, kill: null, breaker: CLOSED }] },
    }),
  );

describe("the breaker's Close action", () => {
  it("requests the close when Close is tapped next to a half-open breaker's line, and the line updates", async () => {
    client.setQueryData(["breaker", "app"], HALF_OPEN);
    expect(render("app")).toContain("Circuit breaker half-open: APP-12 is its one try");
    const fetch = vi.fn(async () => closedAnswer("app"));
    vi.stubGlobal("fetch", fetch);
    tap("Close");
    await vi.waitFor(() => expect(client.getQueryData(["breaker", "app"])).toEqual(CLOSED));
    expect(fetch).toHaveBeenCalledWith(
      "/api/safety/breakers/app/close",
      expect.objectContaining({ method: "POST" }),
    );
    expect(render("app")).toBe("");
  });

  it("keeps the line closed when a read sent before the close answers after it", async () => {
    client.setQueryData(["breaker", "app"], HALF_OPEN);
    render("app");
    let answerRead: (r: Response) => void = () => {};
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? closedAnswer("app")
        : new Promise<Response>((resolve) => {
            answerRead = resolve;
          }),
    );
    vi.stubGlobal("fetch", fetch);
    // The minute's refetch, on its way when Close is tapped: the heart answers it with the breaker still half-open.
    const read = client
      .fetchQuery({ queryKey: ["breaker", "app"], queryFn: () => fetchBreaker("app") })
      .catch((e: unknown) => e);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    tap("Close");
    await vi.waitFor(() => expect(client.getQueryData(["breaker", "app"])).toEqual(CLOSED));
    answerRead(
      new Response(
        JSON.stringify({ global: null, projects: [{ project: "app", kill: null, breaker: HALF_OPEN }] }),
      ),
    );
    await read;
    expect(client.getQueryData(["breaker", "app"])).toEqual(CLOSED);
    expect(render("app")).toBe("");
  });

  it("shows an open breaker's line with its cause and a Close action", () => {
    client.setQueryData(["breaker", "app"], {
      ...HALF_OPEN,
      state: "open",
      halfOpenAt: "2026-12-18T21:30:00.000Z",
      trial: null,
    });
    const html = render("app");
    expect(html).toContain("Circuit breaker open until 2026-12-18T21:30:00.000Z: main is red");
    expect(html).toContain(">Close</button>");
  });

  it("shows nothing while the breaker is closed", () => {
    client.setQueryData(["breaker", "app"], CLOSED);
    expect(render("app")).toBe("");
  });
});
