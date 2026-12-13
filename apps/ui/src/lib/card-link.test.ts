import { describe, expect, it, vi } from "vitest";
import { CardSelection, cardHref, focusBack, followCardLink, linkCardIds, splitCardIds } from "./card-link";
import { type Block, parseMarkdown, parsePlain } from "./markdown";

const exists = (id: string) => ["HEART-87", "UI-36"].includes(id);
const card = (id: string) => ({ type: "card", id });
const text = (value: string) => ({ type: "text", text: value });

const linked = (blocks: Block[]) =>
  blocks.map((b) => (b.type === "paragraph" ? linkCardIds(b.children, exists) : b));

describe("card ids in a message", () => {
  it("turns an existing id into a card link", () => {
    expect(linked(parseMarkdown("See HEART-87."))).toEqual([[text("See "), card("HEART-87"), text(".")]]);
  });

  it("links ids inside bold and italic text", () => {
    expect(linked(parseMarkdown("**HEART-87** and *UI-36*"))).toEqual([
      [
        { type: "strong", children: [card("HEART-87")] },
        text(" and "),
        { type: "em", children: [card("UI-36")] },
      ],
    ]);
  });

  it("leaves an unknown id as text", () => {
    expect(linked(parseMarkdown("See HEART-999."))).toEqual([[text("See HEART-999.")]]);
  });

  it("leaves inline code and code blocks as they are", () => {
    const blocks = parseMarkdown("`HEART-87`\n\n```\nHEART-87\n```");
    expect(linked(blocks)).toEqual([
      [{ type: "code", text: "HEART-87" }],
      { type: "code", lang: "", code: "HEART-87" },
    ]);
  });

  it("leaves code the user typed as text", () => {
    for (const typed of ["run `bite HEART-87` now", "``a ` HEART-87``", "```\nHEART-87"])
      expect(splitCardIds(typed, exists)).toEqual([text(typed)]);
    expect(linked(parsePlain("```\nHEART-87"))).toEqual([[text("```\nHEART-87")]]);
  });

  it("links an id after a closed fence in text that is not markdown", () => {
    expect(splitCardIds("```\nUI-36\n```\nHEART-87", exists)).toEqual([
      text("```\nUI-36\n```\n"),
      card("HEART-87"),
    ]);
  });

  it("leaves an existing link as it is", () => {
    expect(linked(parseMarkdown("[HEART-87](https://example.com/x)"))).toEqual([
      [{ type: "link", href: "https://example.com/x", children: [text("HEART-87")] }],
    ]);
  });

  it("leaves ids that are part of an address, a branch or a file name", () => {
    for (const s of [
      "https://example.com/?card=HEART-87",
      "feat/UI-36-card-links",
      "docs/UI-36.md",
      "UI-36.test.ts",
      "XUI-36x",
    ])
      expect(splitCardIds(s, exists)).toEqual([text(s)]);
  });
});

describe("a card link", () => {
  const click = (over: Partial<Parameters<typeof followCardLink>[0]> = {}) => ({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    ...over,
  });

  it("opens the card instead of leaving the page", () => {
    const event = click();
    const open = vi.fn();
    followCardLink(event, open);
    expect(open).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("leaves a modified click to the browser", () => {
    for (const event of [click({ metaKey: true }), click({ ctrlKey: true }), click({ button: 1 })]) {
      const open = vi.fn();
      followCardLink(event, open);
      expect(open).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
  });

  it("addresses the card on the board", () => {
    expect(cardHref("app", "UI-36")).toBe("/p/app/board?card=UI-36");
  });
});

describe("the open card", () => {
  it("gives focus back to the link without scrolling", () => {
    const opener = { focus: vi.fn(), isConnected: true };
    focusBack(opener);
    expect(opener.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("does not focus a link that left the page", () => {
    const opener = { focus: vi.fn(), isConnected: false };
    focusBack(opener);
    expect(opener.focus).not.toHaveBeenCalled();
  });

  it("tells its listeners about every change", () => {
    const selection = new CardSelection();
    const listener = vi.fn();
    const stop = selection.subscribe(listener);
    selection.open("UI-36", "/p/app", null);
    selection.close();
    selection.close();
    stop();
    selection.open("UI-36", "/p/app", null);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("issue card references in a message", () => {
  const known = (id: string) => id === "#12" || id === "api#7";

  it("links #number and repo#number references to cards that exist", () => {
    expect(splitCardIds("See #12 and api#7, not #99.", known)).toEqual([
      { type: "text", text: "See " },
      { type: "card", id: "#12" },
      { type: "text", text: " and " },
      { type: "card", id: "api#7" },
      { type: "text", text: ", not #99." },
    ]);
  });
});
