import { type AiEntry, ROLES, RoutingPreviewRequest, RoutingState } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { jsxDEV } from "react/jsx-dev-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newAi, setCell } from "../lib/routing";
import { AiPage } from "./ai";

const request = vi.fn();
vi.mock("../lib/api", () => ({ api: (...args: unknown[]) => request(...args) }));

const state = RoutingState.parse({
  revision: "current",
  matrix: Object.fromEntries(
    ROLES.map((role) => [
      role,
      {
        default: ["example"],
        low: null,
        medium: null,
        high: role === "chew" ? ["example"] : null,
        alternateFamily: false,
      },
    ]),
  ),
  cells: [],
  catalogue: [
    {
      ai: { ...newAi([], { runtime: "codex", model: "gpt-first", authKind: "subscription" }), id: "example" },
      health: { state: "disabled", restingUntil: null },
      quota: null,
    },
  ],
  runtimes: [
    {
      runtime: "codex",
      enabled: false,
      installed: true,
      version: null,
      detail: "",
      login: "failed",
      isolated: false,
      authKind: "subscription",
      modelsSource: "reported",
      models: ["gpt-first", "gpt-second", "gpt-third"],
      setup: [{ step: "login", done: false, action: "Sign in to Codex." }],
      quota: null,
    },
  ],
  addable: [
    { runtime: "codex", model: "gpt-second", authKind: "subscription" },
    { runtime: "codex", model: "gpt-third", authKind: "subscription" },
  ],
});

// Server rendering has no DOM. Keep local edits between renders and exercise the controls' own handlers.
vi.mock("react/jsx-dev-runtime", { spy: true });
const edits = new Map<number, unknown>();
let slot = 0;
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const key = slot++;
      const [value] = react.useState(initial);
      return [edits.has(key) ? edits.get(key) : value, (next: unknown) => edits.set(key, next)];
    },
  };
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient();
  client.setQueryData(["routing"], state);
  client.setQueryData(["settings"], {
    values: { routing: { cooldownMinutes: 15 } },
    defaults: { routing: { cooldownMinutes: 5 } },
    overrides: { "routing.cooldownMinutes": 15 },
  });
});
afterEach(() => {
  edits.clear();
  request.mockReset();
  vi.unstubAllGlobals();
  client.clear();
});

function renderPage() {
  slot = 0;
  vi.mocked(jsxDEV).mockClear();
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AiPage />
    </QueryClientProvider>,
  );
}

function control(type: "button" | "select" | "input", name: string) {
  for (const [tag, props] of vi.mocked(jsxDEV).mock.calls) {
    if (tag !== type || !props || typeof props !== "object") continue;
    if ("aria-label" in props && props["aria-label"] === name) return props;
    if (type === "input" && "type" in props && props.type === name) return props;
    if ("children" in props) {
      const text = Array.isArray(props.children) ? props.children.join("") : props.children;
      if (text === name) return props;
    }
  }
  throw new Error(`No ${type} named ${name}`);
}

function click(name: string) {
  const props = control("button", name);
  if (!("onClick" in props) || typeof props.onClick !== "function") throw new Error(`Cannot click ${name}`);
  props.onClick();
}

function change(type: "input" | "select", name: string, value: string) {
  const props = control(type, name);
  if (!("onChange" in props) || typeof props.onChange !== "function")
    throw new Error(`Cannot change ${name}`);
  props.onChange({ target: { value } });
}

describe("the AI page", () => {
  it("shows what Settings showed for AI, saving through the settings API", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const html = renderPage();
    expect(html).toContain("<h1");
    expect(html).toContain("Who takes this?");
    expect(html).toContain("cooldown minutes");
    expect(html).toContain('value="15"');
    expect(html).toContain("Reset to 5");
    const patch = { routing: { cooldownMinutes: 20 } };
    change("input", "number", "20");
    renderPage();
    const cooldown = control("input", "number");
    if (!("onBlur" in cooldown) || typeof cooldown.onBlur !== "function")
      throw new Error("Missing cooldown save");
    cooldown.onBlur();
    expect(request).toHaveBeenCalledWith("PUT", "/api/settings", patch);
    await vi.waitFor(() =>
      expect(invalidate.mock.calls.map(([args]) => args?.queryKey)).toEqual([
        ["settings"],
        ["settings-log"],
        ["state"],
      ]),
    );
  });
});

it("puts the routing editor and tools inside folded Advanced controls", () => {
  const closed = /<details class="[^"]*"><summary[^>]*>Advanced<([\s\S]*)<\/details>/;
  const routing = renderPage().match(closed)?.[1];
  expect(routing).toContain('aria-label="Edit Review · high risk"');
  expect(routing).toContain("Who takes this?");
  click("Tools");
  const tools = renderPage().match(closed)?.[1];
  expect(tools).toContain("Models offered");
  expect(tools).toContain('aria-label="example effort"');
});

it("renders three responsive sections before Advanced", () => {
  const overview = renderPage().split("<details")[0];
  expect(overview?.match(/grid-cols-1[^"]*sm:grid-cols-2/g)).toHaveLength(3);
  expect(overview).toContain("Sign in to Codex.");
  expect(overview).toContain("Quota is unknown.");
  expect(overview).toContain("Add gpt-second via codex");
});

it("confirms enabling by name and sends only the runtime change", async () => {
  renderPage();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("window", { confirm });
  click("Enable codex");
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("codex")));
  expect(request).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  click("Enable codex");
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith("PUT", "/api/settings", { runtimes: { codex: { enabled: true } } }),
  );
});

async function overlappingCatalogueEdits(second: () => void) {
  let catalogue = state.catalogue;
  let releaseSave: (() => void) | undefined;
  const firstSave = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  request.mockImplementation(async (method: string, path: string, patch?: { ais: AiEntry[] }) => {
    if (method === "GET" && path === "/api/routing") return { ...state, catalogue };
    if (method !== "PUT" || path !== "/api/settings" || !patch) throw new Error("Unexpected API request");
    await firstSave;
    catalogue = patch.ais.map((ai) => ({
      ai,
      health: { state: "disabled", restingUntil: null },
      quota: null,
    }));
  });
  click("Add gpt-second via codex");
  try {
    second();
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("PUT", "/api/settings", expect.any(Object)));
    expect(request.mock.calls.filter(([method]) => method === "GET")).toHaveLength(1);
    releaseSave?.();
    await vi.waitFor(() => expect(client.isMutating()).toBe(0));
    return catalogue.map(({ ai }) => ai);
  } finally {
    releaseSave?.();
  }
}

it("keeps both exact Codex models when Add AI saves overlap", async () => {
  renderPage();
  const ais = await overlappingCatalogueEdits(() => click("Add gpt-third via codex"));
  expect(ais.map((ai) => [ai.runtime, ai.model])).toEqual([
    ["codex", "gpt-first"],
    ["codex", "gpt-second"],
    ["codex", "gpt-third"],
  ]);
});

it("keeps a new Codex model when an effort edit overlaps Add AI", async () => {
  renderPage();
  click("Tools");
  renderPage();
  const ais = await overlappingCatalogueEdits(() => change("select", "example effort", "high"));
  expect(ais).toMatchObject([
    { id: "example", effort: "high" },
    { runtime: "codex", model: "gpt-second" },
  ]);
});

function inheritReviewDefault() {
  renderPage();
  click("Edit Review · high risk");
  renderPage();
  click("Inherit the row default");
  renderPage();
  click("Done");
  renderPage();
}

function changeDefaultInAnotherTab() {
  const matrix = setCell(state.matrix, "chew", null, ["unavailable"]);
  const latest = {
    ...state,
    matrix,
    catalogue: [
      ...state.catalogue,
      {
        ai: {
          ...newAi([], { runtime: "claude", model: "opus", authKind: "subscription" }),
          id: "unavailable",
        },
        health: { state: "not_installed", restingUntil: null },
        quota: null,
      },
    ],
  };
  request.mockImplementation(async (method: string, path: string, body: unknown) => {
    if (method === "GET" && path === "/api/routing") return latest;
    if (method === "POST" && path === "/api/routing/preview") {
      const { chew } = RoutingPreviewRequest.parse(body).matrix;
      const unusable =
        chew.high === null && chew.default[0] === "unavailable" ? [{ role: "chew", risk: "high" }] : [];
      return { cells: [], unusable };
    }
    if (method === "PUT" && path === "/api/settings") return;
    throw new Error(`Unexpected request ${method} ${path}`);
  });
  return latest;
}

it("saves only the edited chain through the routing Save button after another tab changes the row", async () => {
  inheritReviewDefault();
  // A refetch while editing must not turn the other tab's new default into a draft edit.
  client.setQueryData(["routing"], changeDefaultInAnotherTab());
  renderPage();
  vi.stubGlobal("window", { confirm: vi.fn(() => true) });
  click("Save");
  await vi.waitFor(() => expect(client.isMutating()).toBe(0));
  expect(request.mock.calls.filter(([method]) => method === "PUT")).toEqual([
    ["PUT", "/api/settings", { routingRevision: "current", routing: { matrix: { chew: { high: null } } } }],
  ]);
  expect(renderPage()).not.toContain("Unsaved changes to the matrix.");
});

it("warns about the newly inherited default on Save and keeps the draft if declined", async () => {
  const draft = setCell(state.matrix, "chew", "high", null);
  client.setQueryData(["routing-preview", draft], { cells: [], unusable: [] });
  inheritReviewDefault();
  const latest = changeDefaultInAnotherTab();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("window", { confirm });
  click("Save");
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Review · high risk")));
  expect(request).toHaveBeenCalledWith("POST", "/api/routing/preview", {
    matrix: setCell(latest.matrix, "chew", "high", null),
  });
  expect(request.mock.calls.some(([method]) => method === "PUT")).toBe(false);
  expect(renderPage()).toContain("Unsaved changes to the matrix.");
});

it("keeps the draft and reports a failed routing preview without writing settings", async () => {
  inheritReviewDefault();
  request.mockResolvedValueOnce(state).mockRejectedValueOnce(new Error("Preview unavailable"));
  click("Save");
  await vi.waitFor(() => expect(client.isMutating()).toBe(0));
  const html = renderPage();
  expect(html).toContain("Preview unavailable");
  expect(html).toContain("Unsaved changes to the matrix.");
  expect(request.mock.calls.some(([method]) => method === "PUT")).toBe(false);
});

it("removes an AI from the latest chains without reverting a new fallback or another model", async () => {
  const other = newAi([], { runtime: "codex", model: "gpt-second", authKind: "subscription" });
  const added = newAi([], { runtime: "codex", model: "gpt-third", authKind: "subscription" });
  const entries = [other, added].map((ai) => ({
    ai,
    health: { state: "ok", restingUntil: null },
    quota: null,
  }));
  const matrix = setCell(state.matrix, "chew", "high", [other.id, "example"]);
  client.setQueryData(["routing"], {
    ...state,
    catalogue: [...entries.slice(0, 1), ...state.catalogue],
    matrix,
  });
  renderPage();
  click("Tools");
  renderPage();
  const latest = setCell(matrix, "chew", "high", [other.id, added.id, "example"]);
  const confirm = vi.fn(() => true);
  vi.stubGlobal("window", { confirm });
  request.mockImplementation(async (method: string) => {
    if (method === "GET") return { ...state, catalogue: [...entries, ...state.catalogue], matrix: latest };
    if (method === "POST") return { cells: [], unusable: [] };
  });
  click("Remove");
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith("PUT", "/api/settings", {
      routingRevision: "current",
      ais: [added, ...state.catalogue.map(({ ai }) => ai)],
      routing: { matrix: { chew: { high: [added.id, "example"] } } },
    }),
  );
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Review · high risk"));
  expect(request).toHaveBeenCalledWith("POST", "/api/routing/preview", {
    matrix: setCell(latest, "chew", "high", [added.id, "example"]),
    ais: [added, ...state.catalogue.map(({ ai }) => ai)],
  });
});

it("keeps the matrix draft when another tab changes routing after preview", async () => {
  inheritReviewDefault();
  request
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ cells: [], unusable: [] })
    .mockRejectedValueOnce(new Error("AI settings changed in another tab."));
  click("Save");
  await vi.waitFor(() => expect(client.isMutating()).toBe(0));
  const html = renderPage();
  expect(html).toContain("AI settings changed in another tab.");
  expect(html).toContain("Unsaved changes to the matrix.");
});
