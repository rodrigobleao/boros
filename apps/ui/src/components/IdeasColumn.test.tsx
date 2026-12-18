import type { Idea } from "@boros/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: vi.fn(), useQueryClient: vi.fn() }));

const { IdeasColumn, SaveIdeaButton } = await import("./IdeasColumn");

const idea = (id: string, text: string): Idea => ({
  id,
  project: "app",
  text,
  status: "open",
  createdAt: "2026-12-01T00:00:00Z",
  sessionId: null,
});

describe("the Ideas column", () => {
  it("lists each idea by its first line with Interview and Delete", () => {
    const html = renderToStaticMarkup(
      <IdeasColumn
        ideas={[idea("idea-0002", "second line first\nmore"), idea("idea-0001", "older")]}
        pending={[]}
        onInterview={() => {}}
        onDelete={() => {}}
        onDiscard={() => {}}
      />,
    );
    expect(html.indexOf("second line first")).toBeLessThan(html.indexOf("older"));
    expect(html).not.toContain("more");
    expect(html.match(/Interview/g)).toHaveLength(2);
    expect(html.match(/Delete/g)).toHaveLength(2);
  });

  it("shows an idea kept on the device as Pending sync", () => {
    const html = renderToStaticMarkup(
      <IdeasColumn
        ideas={[]}
        pending={[{ id: "idea-0003", project: "app", text: "offline thought", savedAt: 1 }]}
        onInterview={() => {}}
        onDelete={() => {}}
        onDiscard={() => {}}
      />,
    );
    expect(html).toContain("offline thought");
    expect(html).toContain("Pending sync");
  });

  it("offers Save as idea only for text", () => {
    expect(renderToStaticMarkup(<SaveIdeaButton text="x" onSave={() => {}} />)).toContain("Save as idea");
    expect(renderToStaticMarkup(<SaveIdeaButton text="  " onSave={() => {}} />)).toContain("disabled");
  });

  it("keeps an idea the heart refused on the column with the reason and a way to discard it", () => {
    const html = renderToStaticMarkup(
      <IdeasColumn
        ideas={[]}
        pending={[{ id: "idea-0004", project: "app", text: "lost?", savedAt: 1, refused: "unknown project" }]}
        onInterview={() => {}}
        onDelete={() => {}}
        onDiscard={() => {}}
      />,
    );
    expect(html).toContain("Not saved: unknown project");
    expect(html).toContain("Discard");
    expect(html).not.toContain("Pending sync");
  });
});
