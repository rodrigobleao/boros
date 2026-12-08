import type { Card, CardStatus } from "@boros/shared";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BoardColumns, EmptyBoard } from "./BoardColumns";

const card = (id: string, status: CardStatus): Card => ({
  id,
  title: id,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status,
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 1,
  acceptance: ["works"],
  createdAt: "2026-12-04T00:00:00Z",
  references: [],
});

const render = (cards: Card[]) =>
  renderToStaticMarkup(
    <BoardColumns cards={cards} renderCard={(c) => <p key={c.id}>{c.id}</p>} onCreate={() => {}} />,
  );
const headings = (html: string) => [...html.matchAll(/<\/span>([^<]+)(?:<!-- -->)? <span/g)].map((m) => m[1]);

describe("board", () => {
  it("renders only the columns that hold a card", () => {
    const html = render([card("APP-1", "done"), card("APP-2", "ready")]);
    expect(headings(html)).toEqual(["Ready", "Done"]);
    expect(html).not.toContain("Create new card");
  });

  it("adds a column when an update moves a card into it, and drops the emptied one", () => {
    expect(headings(render([card("APP-1", "ready")]))).toEqual(["Ready"]);
    expect(headings(render([card("APP-1", "in_progress")]))).toEqual(["In progress"]);
  });

  it("shows only the empty state when there are no cards", () => {
    const html = render([]);
    expect(html).toContain("Create new card");
    expect(html).not.toContain("<section");
    expect(html).not.toContain("<h2");
  });

  it("creates a card from the empty state's button", () => {
    const onCreate = vi.fn();
    const button = Children.toArray(EmptyBoard({ onCreate }).props.children).find(
      (child) => isValidElement<{ onClick: () => void }>(child) && child.type === "button",
    );
    if (!isValidElement<{ onClick: () => void }>(button)) throw new Error("the empty state has no button");
    button.props.onClick();
    expect(onCreate).toHaveBeenCalledOnce();
  });
});
