import { ROLES, RoutingState } from "@boros/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { newAi } from "../lib/routing";
import { AiPage } from "./ai";

const put = vi.fn();
vi.mock("../lib/api", () => ({ api: (...args: unknown[]) => put(...args) }));
let submit: (patch: unknown) => Promise<boolean>;
let toolsTab = false;
const invalidate = vi.fn();
const state = RoutingState.parse({
  matrix: Object.fromEntries(
    ROLES.map((role) => [
      role,
      { default: ["example"], low: null, medium: null, high: null, alternateFamily: false },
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
      models: ["gpt-first", "gpt-second"],
      setup: [{ step: "login", done: false, action: "Sign in to Codex." }],
      quota: null,
    },
  ],
  addable: [{ runtime: "codex", model: "gpt-second", authKind: "subscription" }],
});
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (value: unknown) => react.useState(toolsTab && value === "routing" ? "tools" : value),
  };
});
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) =>
    queryKey[0] === "routing"
      ? { data: state }
      : {
          data: {
            values: { routing: { cooldownMinutes: 15 } },
            defaults: { routing: { cooldownMinutes: 5 } },
            overrides: { "routing.cooldownMinutes": 15 },
          },
        },
  useQueryClient: () => ({ invalidateQueries: invalidate }),
}));
vi.mock("../components/SettingsAi", async (original) => {
  const { SettingsAi } = await original<typeof import("../components/SettingsAi")>();
  return {
    SettingsAi: ({ save }: { save: typeof submit }) => {
      submit = save;
      return <SettingsAi save={save} />;
    },
  };
});

describe("the AI page", () => {
  it("shows what Settings showed for AI, saving through the settings API", async () => {
    const html = renderToStaticMarkup(<AiPage />);
    expect(html).toContain("<h1");
    expect(html).toContain("Who takes this?");
    expect(html).toContain("cooldown minutes");
    expect(html).toContain('value="15"');
    expect(html).toContain("Reset to 5");
    const patch = { routing: { cooldownMinutes: 20 } };
    expect(await submit(patch)).toBe(true);
    expect(put).toHaveBeenCalledWith("PUT", "/api/settings", patch);
    expect(invalidate.mock.calls.map(([args]) => args.queryKey)).toEqual([
      ["settings"],
      ["settings-log"],
      ["state"],
    ]);
  });
});

it("puts the routing editor and tools inside folded Advanced controls", () => {
  const closed = /<details class="[^"]*"><summary[^>]*>Advanced<([\s\S]*)<\/details>/;
  const routing = renderToStaticMarkup(<AiPage />).match(closed)?.[1];
  expect(routing).toContain('aria-label="Edit Review · high risk"');
  expect(routing).toContain("Who takes this?");
  toolsTab = true;
  try {
    const tools = renderToStaticMarkup(<AiPage />).match(closed)?.[1];
    expect(tools).toContain("Models offered");
    expect(tools).toContain('aria-label="example effort"');
  } finally {
    toolsTab = false;
  }
});

it("renders three responsive sections before Advanced", () => {
  const overview = renderToStaticMarkup(<AiPage />).split("<details")[0];
  expect(overview?.match(/grid-cols-1[^"]*sm:grid-cols-2/g)).toHaveLength(3);
  expect(overview).toContain("Sign in to Codex.");
  expect(overview).toContain("Quota is unknown.");
  expect(overview).toContain("Add gpt-second via codex");
});

it("confirms enabling by name and sends only the runtime change", async () => {
  renderToStaticMarkup(<AiPage />);
  const confirm = vi.fn(() => false);
  vi.stubGlobal("window", { confirm });
  try {
    put.mockClear();
    const patch = { runtimes: { codex: { enabled: true } } };
    expect(await submit(patch)).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("codex"));
    expect(put).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    expect(await submit(patch)).toBe(true);
    expect(put).toHaveBeenCalledWith("PUT", "/api/settings", patch);
  } finally {
    vi.unstubAllGlobals();
  }
});
