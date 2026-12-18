import type { Idea } from "@boros/shared";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: vi.fn(), useQueryClient: vi.fn() }));

const { FailedSends, IdeasColumn, SaveIdeaButton } = await import("./IdeasColumn");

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
      />,
    );
    expect(html).toContain("offline thought");
    expect(html).toContain("Pending sync");
  });

  it("offers Save as idea only for text", () => {
    expect(renderToStaticMarkup(<SaveIdeaButton text="x" onSave={() => {}} />)).toContain("Save as idea");
    expect(renderToStaticMarkup(<SaveIdeaButton text="  " onSave={() => {}} />)).toContain("disabled");
  });

  it("offers each message the head did not take as an idea instead of an error", () => {
    const saved: string[] = [];
    type Row = ReactElement<{ children: [unknown, ReactElement<{ onSave: () => void }>] }>;
    const list = FailedSends({
      sends: [{ key: "local-1", text: "build a thing" }],
      onSave: (t) => saved.push(t),
    }) as ReactElement<{ children: Row[] }>;
    list.props.children[0]?.props.children[1].props.onSave();
    expect(saved).toEqual(["build a thing"]);
    expect(renderToStaticMarkup(list)).toContain("Save as idea");
  });
});
