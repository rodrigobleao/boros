import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SettingsAi } from "./SettingsAi";

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, error: null }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

describe("the AI controls", () => {
  it("offers the Routing and Tools tabs while the state loads", () => {
    const html = renderToStaticMarkup(<SettingsAi save={async () => true} />);
    expect(html).toContain("Routing");
    expect(html).toContain("Tools");
    expect(html).toContain("Loading…");
  });
});
