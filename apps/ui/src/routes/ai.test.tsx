import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AiPage } from "./ai";

const invalidate = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { values: { routing: { cooldownMinutes: 15 } } } }),
  useQueryClient: () => ({ invalidateQueries: invalidate }),
}));
vi.mock("../components/SettingsAi", () => ({
  SettingsAi: ({ save }: { save: unknown }) => (
    <div data-save={typeof save}>runtimes, AIs, routing matrix, Who takes this?</div>
  ),
}));

describe("the AI page", () => {
  it("shows what Settings showed for AI, saving through the settings API", () => {
    const html = renderToStaticMarkup(<AiPage />);
    expect(html).toContain("<h1");
    expect(html).toContain("runtimes, AIs, routing matrix, Who takes this?");
    expect(html).toContain('data-save="function"');
    expect(html).toContain("Cooldown minutes");
    expect(html).toContain('value="15"');
  });
});
