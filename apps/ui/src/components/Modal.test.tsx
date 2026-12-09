import type { Card } from "@boros/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { startForm } from "../lib/questions";
import { CardDetailsModal } from "./CardDetails";
import { Modal } from "./Modal";
import { QuestionsDialog } from "./QuestionsForm";

// The tests run without a DOM, a router or a connection to the heart.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => () => {},
}));
vi.mock("../lib/board-react", () => ({
  useOptimisticBoard: () => ({ board: { notices: () => [], changes: () => [] } }),
}));

vi.mock("../lib/hooks", () => ({ useLive: () => ({}) }));

const nothing = () => {};

const card: Card = {
  id: "FIX-97",
  project: "app",
  repo: "app",
  title: "A long card",
  description: "Line\n".repeat(200),
  type: "fix",
  status: "blocked",
  risk: "low",
  version: "v1",
  priorityCritical: false,
  acceptance: ["It works"],
  writeScope: ["src/**"],
  dependsOn: [],
  consumes: [],
  produces: [],
  skills: [],
  references: [],
  tokenBudget: 1000,
  createdAt: "2026-01-01T00:00:00Z",
};

const groups = [
  {
    title: "Storage",
    questions: [
      {
        id: "db",
        text: "Which database?",
        options: [{ label: "sqlite" }, { label: "postgres" }],
        recommended: 0,
        reason: "Simple",
      },
    ],
  },
];

const dialogs: Array<[string, ReactNode]> = [
  [
    "the card modal",
    <CardDetailsModal
      key="card"
      project="app"
      card={card}
      onClose={nothing}
      onBite={nothing}
      onApprove={nothing}
    />,
  ],
  [
    "the shared modal",
    <Modal key="modal" title="Digest" onClose={nothing}>
      Content
    </Modal>,
  ],
  [
    "the questions form",
    <QuestionsDialog
      key="questions"
      sessionId="s1"
      groups={groups}
      state={startForm(groups)}
      onChange={nothing}
      onClose={nothing}
      onSent={nothing}
    />,
  ],
];

/** The tag name and classes of every element, in document order. */
function elements(node: ReactNode) {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>,
  );
  return [...html.matchAll(/<([a-z0-9]+)((?:\s[^<>]*)?)>/g)].map(([, tag = "", attributes = ""]) => ({
    tag,
    classes: (/\sclass="([^"]*)"/.exec(attributes)?.[1] ?? "").split(" "),
  }));
}

const SCROLLS = /(^|:)overflow(-y)?-(auto|scroll)$/;

describe.each(dialogs)("%s", (_name, node) => {
  it("never scrolls the dialog itself", () => {
    const dialog = elements(node).find((e) => e.tag === "dialog");
    expect(dialog?.classes).toContain("overflow-hidden");
  });

  it("sizes its column from the dialog's content box, inside the border", () => {
    const [dialog, column] = elements(node);
    expect(dialog?.classes).toEqual(expect.arrayContaining(["open:flex", "open:flex-col"]));
    expect(column?.classes).toEqual(expect.arrayContaining(["flex", "flex-col", "flex-auto", "min-h-0"]));
    expect(column?.classes).not.toContain("max-h-[inherit]");
  });

  it("scrolls only its body, below a header that stays in place", () => {
    const all = elements(node);
    const scrolling = all.filter((e) => e.classes.some((c) => SCROLLS.test(c)));
    expect(scrolling).toHaveLength(1);
    expect(scrolling[0]?.classes).toEqual(expect.arrayContaining(["overflow-y-auto", "min-h-0", "flex-1"]));
    const header = all.findIndex((e) => e.tag === "header");
    expect(header).toBeGreaterThan(-1);
    expect(all.indexOf(scrolling[0] as (typeof all)[number])).toBeGreaterThan(header);
  });
});
