import type { SessionInfo } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { jsxDEV } from "react/jsx-dev-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The heart, as the composer reaches it: what each request answers, and every request made.
const heart = vi.hoisted(() => ({
  calls: [] as { method: string; path: string; body: unknown }[],
  answer: (_method: string, _path: string): Promise<unknown> => Promise.resolve({ ok: true }),
}));
vi.mock("../lib/api", () => ({
  api: (method: string, path: string, body?: unknown) => {
    heart.calls.push({ method, path, body });
    return heart.answer(method, path);
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useLocation: () => ({ pathname: "/p/app" }),
  useNavigate: () => () => Promise.resolve(),
  Link: () => null,
}));
vi.mock("./MicButton", () => ({ MicButton: () => null }));
vi.mock("./chat/MessageMeta", () => ({ MessageMeta: () => null }));
vi.mock("./chat/CopyButton", () => ({ CopyStatus: () => null, CopyButton: () => null }));
vi.mock("../lib/board-react", () => ({
  useOptimisticBoard: () => ({ board: null }),
  useBoardView: () => ({ cards: [] }),
}));

// Server rendering has no DOM: state is kept between renders, effects run after each one, and the controls' own
// handlers are called as a tap or a keystroke would call them.
vi.mock("react/jsx-dev-runtime", { spy: true });
const kept = vi.hoisted(() => ({
  states: new Map<number, unknown>(),
  slot: 0,
  effects: [] as (() => unknown)[],
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const key = kept.slot++;
      const [first] = react.useState(initial);
      const value = kept.states.has(key) ? kept.states.get(key) : first;
      const set = (next: unknown) => {
        const now = kept.states.has(key) ? kept.states.get(key) : first;
        kept.states.set(key, typeof next === "function" ? (next as (v: unknown) => unknown)(now) : next);
      };
      return [value, set];
    },
    useEffect: (effect: () => unknown) => {
      kept.effects.push(effect);
    },
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  };
});

const stored = new Map<string, string>();
vi.stubGlobal("window", {
  localStorage: {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  },
  confirm: () => true,
});

const { Chat } = await import("./Chat");

const session = (id: string): SessionInfo => ({
  id,
  project: "app",
  kind: "head",
  state: "waiting_user",
  title: "Chat",
  cardId: null,
  runtime: "fake",
  tier: "standard",
  role: "head",
  costUsd: 0,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
  chat: { kind: "free", cardId: null, titleSource: "default", archivedAt: null },
});

let client: QueryClient;
let chat: SessionInfo | undefined;
let n = 0;
beforeEach(() => {
  chat = session(`s${++n}`);
  client = new QueryClient();
  client.setQueryData(["cards", "app"], []);
  client.setQueryData(["messages", chat.id], []);
  heart.calls.length = 0;
  heart.answer = () => Promise.resolve({ ok: true });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  kept.states.clear();
  stored.clear();
  client.clear();
  vi.restoreAllMocks();
});

function paint(project: string | null): string {
  kept.slot = 0;
  kept.effects = [];
  vi.mocked(jsxDEV).mockClear();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Chat session={chat} project={project} commands={false} />
    </QueryClientProvider>,
  );
}

/** Renders the chat until its effects change nothing more, as a browser would. */
function render(project: string | null = "app"): string {
  let html = paint(project);
  for (let i = 0; i < 5; i++) {
    for (const effect of kept.effects) effect();
    const next = paint(project);
    if (next === html) break;
    html = next;
  }
  return html;
}

type Props = Record<string, unknown>;
function control(tag: "button" | "textarea" | "form", name?: string): Props {
  for (const [type, props] of vi.mocked(jsxDEV).mock.calls) {
    if (type !== tag || !props || typeof props !== "object") continue;
    const p = props as Props;
    if (name === undefined || p["aria-label"] === name || p.children === name) return p;
  }
  throw new Error(`No ${tag} named ${name ?? "(any)"}`);
}

const type = (text: string) =>
  (control("textarea", "Message").onChange as (e: unknown) => void)({ target: { value: text } });
const typed = () => control("textarea", "Message").value;
/** A tap, with the event React hands to the handler. */
const tap = (name: string) => (control("button", name).onClick as (e: unknown) => void)({ type: "click" });
const submit = () => (control("form").onSubmit as (e: unknown) => void)({ preventDefault: () => {} });
const settled = () => new Promise((r) => setTimeout(r, 0));
const ideasPosted = () => heart.calls.filter((c) => c.path === "/api/projects/app/ideas");
const statusOf = (html: string) => /<p role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];

describe("Save as idea in the composer", () => {
  it("shows a Save as idea button next to Send once there is text", () => {
    render();
    expect(control("button", "Save as idea").disabled).toBe(true);
    type("dark mode for the board");
    const html = render();
    expect(control("button", "Save as idea").disabled).toBe(false);
    expect(html.indexOf(">Send</button>")).toBeGreaterThan(-1);
    expect(html.indexOf(">Send</button>")).toBeLessThan(html.indexOf("Save as idea</button>"));
  });

  it("saves the idea, clears the composer, starts no head session and announces Idea saved", async () => {
    render();
    type("dark mode for the board");
    render();
    tap("Save as idea");
    await settled();
    const html = render();
    expect(ideasPosted().map((c) => c.body)).toEqual([
      { id: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/), text: "dark mode for the board" },
    ]);
    expect(heart.calls.filter((c) => c.path !== "/api/projects/app/ideas")).toEqual([]);
    expect(typed()).toBe("");
    expect(statusOf(html)).toBe("Idea saved");
  });

  it("offers no Save as idea outside a project", () => {
    expect(render(null)).not.toContain("Save as idea");
  });
});

describe("a Send the head does not take", () => {
  const refuse = (error: Error) => {
    heart.answer = (_method, path) =>
      path === "/api/chat" ? Promise.reject(error) : Promise.resolve({ ok: true });
  };

  it("keeps the typed text in the composer and offers Save as idea instead of an error", async () => {
    refuse(Object.assign(new Error("the runtime is not available"), { status: 400 }));
    render();
    type("build the export");
    render();
    submit();
    await settled();
    const html = render();
    expect(heart.calls.map((c) => c.path)).toEqual(["/api/chat"]);
    expect(typed()).toBe("build the export");
    expect(html).toContain("The head is not available now. Save what you typed as an idea.");
    expect(control("button", "Save as idea").disabled).toBe(false);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("Not sent");
    expect(html).not.toContain("the runtime is not available");
  });

  it("keeps the text when the heart cannot be reached at all, and saves it as an idea on a tap", async () => {
    refuse(new TypeError("Failed to fetch"));
    render();
    type("build the export");
    render();
    submit();
    await settled();
    render();
    tap("Save as idea");
    await settled();
    const html = render();
    expect(ideasPosted().map((c) => (c.body as { text: string }).text)).toEqual(["build the export"]);
    expect(typed()).toBe("");
    expect(statusOf(html)).toBe("Idea saved");
    expect(html).not.toContain("The head is not available now");
  });

  it("puts the text back only once, so sending it again and failing does not double it", async () => {
    refuse(new TypeError("Failed to fetch"));
    render();
    type("build the export");
    render();
    submit();
    await settled();
    render();
    render();
    expect(typed()).toBe("build the export");
    submit();
    await settled();
    render();
    expect(typed()).toBe("build the export");
  });
});

describe("a chat without a head to write to", () => {
  it("still takes text in a project and offers to save it as an idea", () => {
    chat = undefined;
    render();
    expect(control("textarea", "Message").disabled).toBe(false);
    type("an idea for later");
    const html = render();
    expect(html).toContain("The head is not available now. Save what you typed as an idea.");
    expect(control("button", "Save as idea").disabled).toBe(false);
  });
});
