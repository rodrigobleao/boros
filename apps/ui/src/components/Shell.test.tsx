import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Sidebar } from "./Shell";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  Outlet: () => null,
  useRouter: () => ({}),
}));
vi.mock("../lib/hooks", () => ({
  useSessions: () => ({ data: [] }),
  useCards: () => ({ data: [] }),
  useFeast: () => ({ data: undefined }),
  useHeart: () => ({ data: undefined }),
  useLive: () => ({ on: () => () => {} }),
  unread: {},
  hoursLabel: () => "",
  timeUntil: () => "",
}));
vi.mock("./ChatList", () => ({ ChatList: () => null }));
vi.mock("./DigestViews", () => ({ DigestNavLink: () => null }));

describe("the navigation", () => {
  it("has an AI entry that opens /ai, on desktop and in the mobile drawer", () => {
    // The same Sidebar is the desktop column and the mobile drawer.
    const html = renderToStaticMarkup(<Sidebar project={undefined} onNavigate={() => {}} />);
    expect(html).toContain('<a href="/ai"');
    expect(html).toMatch(/href="\/ai"[^>]*>AI<\/a>/);
    expect(html).toContain('href="/settings"');
  });
});
