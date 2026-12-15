import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SETTINGS_SECTIONS } from "../lib/settings-sections";
import { SettingsPage } from "./settings";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("../components/ReleaseMajor", () => ({ ReleaseMajor: () => null }));
vi.mock("../components/SettingsAi", () => ({ SettingsAi: () => <div>AI CONTROLS</div> }));

const values = {
  notifications: { schedule: [], events: {}, defaultPeriod: "work", digestAt: null },
  release: {},
  ...Object.fromEntries(SETTINGS_SECTIONS.map((s) => [s.key, {}])),
};
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) =>
    queryKey[0] === "settings" ? { data: { values, defaults: values, overrides: {} } } : { data: [] },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

describe("the Settings page", () => {
  it("has no AI controls, only a link to the AI page", () => {
    const html = renderToStaticMarkup(<SettingsPage />);
    expect(html).not.toContain("AI CONTROLS");
    expect(html).not.toContain("Cooldown");
    expect(html).toContain('<a href="/ai">Open the AI page</a>');
  });
});
