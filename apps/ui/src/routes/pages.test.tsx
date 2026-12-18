import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { jsxDEV } from "react/jsx-dev-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The device's storage and a heart that cannot be reached: the capture page has to work with these alone.
const device = vi.hoisted(() => {
  const items = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    },
  });
  return items;
});
const heart = vi.hoisted(() => ({ calls: [] as { path: string; body: unknown }[], reachable: false }));
vi.mock("../lib/api", () => ({
  api: (_method: string, path: string, body?: unknown) => {
    heart.calls.push({ path, body });
    return heart.reachable ? Promise.resolve({}) : Promise.reject(new TypeError("Failed to fetch"));
  },
}));
vi.mock("../lib/board-react", () => ({ useBoardView: () => ({}), useOptimisticBoard: () => ({}) }));
vi.mock("../components/Chat", () => ({ Chat: () => null }));
vi.mock("../components/CardDetails", () => ({
  AttemptChip: () => null,
  BoardNotices: () => null,
  CardActions: () => null,
  CardDetailsModal: () => null,
  Loader: () => null,
  useCardAttempts: () => ({}),
}));

// Server rendering has no DOM: state is kept between renders and the controls' own handlers are called.
vi.mock("react/jsx-dev-runtime", { spy: true });
const kept = vi.hoisted(() => ({ states: new Map<number, unknown>(), slot: 0 }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const key = kept.slot++;
      const [first] = react.useState(initial);
      return [
        kept.states.has(key) ? kept.states.get(key) : first,
        (next: unknown) => void kept.states.set(key, next),
      ];
    },
  };
});

const { IdeaCapturePage } = await import("./pages");
const { ideaOutbox } = await import("../lib/idea-outbox");

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient();
  device.set("boros.ideaProjects", JSON.stringify(["app", "web"]));
  device.set("boros.project", "web");
  heart.reachable = false;
  heart.calls.length = 0;
});
afterEach(() => {
  kept.states.clear();
  device.clear();
  ideaOutbox().reload();
  client.clear();
});

function render(): string {
  kept.slot = 0;
  vi.mocked(jsxDEV).mockClear();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <IdeaCapturePage />
    </QueryClientProvider>,
  );
}

type Props = Record<string, unknown>;
function control(tag: "button" | "textarea" | "select"): Props {
  for (const [type, props] of vi.mocked(jsxDEV).mock.calls)
    if (type === tag && props && typeof props === "object") return props as Props;
  throw new Error(`No ${tag}`);
}
const change = (tag: "textarea" | "select", value: string) =>
  (control(tag).onChange as (e: unknown) => void)({ target: { value } });
const tapSave = () => (control("button").onClick as (e: unknown) => void)({ type: "click" });
const onDevice = () =>
  JSON.parse(device.get("boros.ideaOutbox") ?? "[]") as { project: string; text: string }[];
const settled = () => new Promise((r) => setTimeout(r, 0));

describe("the New idea page", () => {
  it("opens on the last project the user had open, with the heart unreachable", () => {
    const html = render();
    expect(control("select").value).toBe("web");
    expect(html).toContain('<option value="app">app</option>');
    expect(html).toContain("New idea");
  });

  it("saves the idea on the device for the remembered project while the heart is unreachable", async () => {
    render();
    change("textarea", "offline thought");
    render();
    tapSave();
    await settled();
    const html = render();
    expect(onDevice()).toMatchObject([{ project: "web", text: "offline thought" }]);
    expect(control("textarea").value).toBe("");
    expect(html).toMatch(/<p role="status"[^>]*>Idea saved<\/p>/);
  });

  it("saves to the project the user changed to before saving", async () => {
    heart.reachable = true;
    render();
    change("select", "app");
    render();
    expect(control("select").value).toBe("app");
    change("textarea", "for the other project");
    render();
    tapSave();
    await settled();
    expect(heart.calls.filter((c) => c.path.endsWith("/ideas"))).toEqual([
      { path: "/api/projects/app/ideas", body: { id: expect.any(String), text: "for the other project" } },
    ]);
    expect(onDevice()).toEqual([]);
  });

  it("keeps the text and says why when the idea cannot be kept", () => {
    render();
    change("textarea", "x".repeat(20_001));
    render();
    tapSave();
    const html = render();
    expect(control("textarea").value).toHaveLength(20_001);
    expect(html).toContain("An idea can have up to 20000 characters.");
    expect(onDevice()).toEqual([]);
  });

  it("offers nothing to save into while no project is known on the device", () => {
    device.delete("boros.ideaProjects");
    render();
    change("textarea", "nowhere to go");
    render();
    expect(control("button").disabled).toBe(true);
  });
});
