import { ROLES } from "@boros/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SettingsAi } from "./SettingsAi";

let loaded = false;
let tools = false;
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (value: unknown) => react.useState(tools && value === "routing" ? "tools" : value),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: loaded
      ? {
          matrix: Object.fromEntries(
            ROLES.map((role) => [
              role,
              { default: ["example"], low: null, medium: null, high: null, alternateFamily: false },
            ]),
          ),
          catalogue: [],
          runtimes: [],
          addable: [],
          performance: [],
          cells: [],
        }
      : undefined,
    error: null,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

describe("the AI controls", () => {
  it("offers the Routing and Tools tabs while the state loads", () => {
    const html = renderToStaticMarkup(<SettingsAi save={async () => true} />);
    expect(html).toContain("Routing");
    expect(html).toContain("Tools");
    expect(html).toContain("Loading…");
  });
  it("renders the routing matrix and Who takes this? plus runtimes and AIs under Tools", () => {
    loaded = true;
    try {
      const page = <SettingsAi save={async () => true} />;
      const routing = renderToStaticMarkup(page);
      expect(routing).toContain("Who takes this?");
      expect(routing).toContain("example");
      tools = true;
      const html = renderToStaticMarkup(page);
      expect(html).toContain(">Runtimes</h3>");
      expect(html).toContain(">AIs</h3>");
    } finally {
      loaded = false;
      tools = false;
    }
  });
});
