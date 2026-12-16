import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AiPage } from "./ai";

const put = vi.fn();
vi.mock("../lib/api", () => ({ api: (...args: unknown[]) => put(...args) }));
let submit: (patch: unknown) => Promise<boolean>;
const invalidate = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: {
      values: { routing: { cooldownMinutes: 15 } },
      defaults: { routing: { cooldownMinutes: 5 } },
      overrides: { "routing.cooldownMinutes": 15 },
    },
  }),
  useQueryClient: () => ({ invalidateQueries: invalidate }),
}));
vi.mock("../components/SettingsAi", () => ({
  SettingsAi: ({ save }: { save: typeof submit }) => {
    submit = save;
    return <div data-save={typeof save}>runtimes, AIs, routing matrix, Who takes this?</div>;
  },
}));

describe("the AI page", () => {
  it("shows what Settings showed for AI, saving through the settings API", async () => {
    const html = renderToStaticMarkup(<AiPage />);
    expect(html).toContain("<h1");
    expect(html).toContain("runtimes, AIs, routing matrix, Who takes this?");
    expect(html).toContain('data-save="function"');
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
