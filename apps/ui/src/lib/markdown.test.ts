import { describe, expect, it } from "vitest";
import { type Block, type Inline, parseInline, parseMarkdown, parsePlain } from "./markdown";

const text = (value: string): Inline => ({ type: "text", text: value });
const paragraph = (...children: Inline[]): Block => ({ type: "paragraph", children });

describe("inline markdown", () => {
  it("formats bold, italic and inline code", () => {
    expect(parseInline("a **b** *c* _d_ `e`")).toEqual([
      text("a "),
      { type: "strong", children: [text("b")] },
      text(" "),
      { type: "em", children: [text("c")] },
      text(" "),
      { type: "em", children: [text("d")] },
      text(" "),
      { type: "code", text: "e" },
    ]);
  });

  it("nests italic inside bold", () => {
    expect(parseInline("**a *b* c**")).toEqual([
      { type: "strong", children: [text("a "), { type: "em", children: [text("b")] }, text(" c")] },
    ]);
    expect(parseInline("***a***")).toEqual([
      { type: "strong", children: [{ type: "em", children: [text("a")] }] },
    ]);
  });

  it("keeps markers inside inline code as written", () => {
    expect(parseInline("`**a**`")).toEqual([{ type: "code", text: "**a**" }]);
  });

  it("formats a link, with parentheses in its address", () => {
    expect(parseInline("[the **docs**](https://example.com/a_(b))")).toEqual([
      {
        type: "link",
        href: "https://example.com/a_(b)",
        children: [text("the "), { type: "strong", children: [text("docs")] }],
      },
    ]);
  });

  it.each([
    "[x](javascript:alert(1))",
    "[x](JavaScript:alert(1))",
    "[x](data:text/html,hi)",
    "[x](docs/a.md)",
  ])("leaves a link without a web or mail address as text: %s", (source) => {
    expect(parseInline(source)).toEqual([text(source)]);
  });

  it.each([
    "**open",
    "`open",
    "[open](https://example.com",
    "2 * 3 * 4",
    "src/*.ts and lib/*.ts",
    "snake_case_name",
    "a ** b",
  ])("leaves malformed or accidental markers as text: %s", (source) => {
    expect(parseInline(source)).toEqual([text(source)]);
  });

  it("formats bold text that ends with a slash", () => {
    expect(parseInline("**apps/**")).toEqual([{ type: "strong", children: [text("apps/")] }]);
  });

  it("keeps an escaped marker", () => {
    expect(parseInline("\\*a\\*")).toEqual([text("*a*")]);
  });

  it("keeps HTML as text", () => {
    expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([text("<img src=x onerror=alert(1)>")]);
  });
});

describe("markdown blocks", () => {
  it("reads headings", () => {
    expect(parseMarkdown("# One\n### Three ###")).toEqual([
      { type: "heading", level: 1, children: [text("One")] },
      { type: "heading", level: 3, children: [text("Three")] },
    ]);
  });

  it("keeps the line breaks of a paragraph and splits on blank lines", () => {
    expect(parseMarkdown("a\nb\n\nc")).toEqual([paragraph(text("a\nb")), paragraph(text("c"))]);
  });

  it("reads bullet and numbered lists", () => {
    expect(parseMarkdown("Steps:\n- a\n- b\n\n3. c\n4. d")).toEqual([
      paragraph(text("Steps:")),
      { type: "list", ordered: false, start: 1, items: [[paragraph(text("a"))], [paragraph(text("b"))]] },
      { type: "list", ordered: true, start: 3, items: [[paragraph(text("c"))], [paragraph(text("d"))]] },
    ]);
  });

  it("nests an indented list in its item", () => {
    expect(parseMarkdown("- a\n  - b\n- c")).toEqual([
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [
          [paragraph(text("a")), { type: "list", ordered: false, start: 1, items: [[paragraph(text("b"))]] }],
          [paragraph(text("c"))],
        ],
      },
    ]);
  });

  it("does not start a list from a number that wraps onto a new line", () => {
    expect(parseMarkdown("It was\n2024. Then")).toEqual([paragraph(text("It was\n2024. Then"))]);
  });

  it("reads a blockquote with its own blocks", () => {
    expect(parseMarkdown("> # T\n> a\n\nb")).toEqual([
      {
        type: "quote",
        children: [{ type: "heading", level: 1, children: [text("T")] }, paragraph(text("a"))],
      },
      paragraph(text("b")),
    ]);
  });

  it("reads a fenced block with its language, without formatting inside", () => {
    expect(parseMarkdown("```ts\nconst a = '**';\n\n# no\n```\nafter")).toEqual([
      { type: "code", lang: "ts", code: "const a = '**';\n\n# no" },
      paragraph(text("after")),
    ]);
  });

  it("removes the indentation of a fence inside a list item", () => {
    expect(parseMarkdown("- run\n  ```sh\n  ls\n  ```")).toEqual([
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [[paragraph(text("run")), { type: "code", lang: "sh", code: "ls" }]],
      },
    ]);
  });

  it("keeps a boros block's language", () => {
    expect(parseMarkdown('```boros-report\n{"status":"done"}\n```')).toEqual([
      { type: "code", lang: "boros-report", code: '{"status":"done"}' },
    ]);
  });

  it("falls back to plain text from a fence that never closes", () => {
    expect(parseMarkdown("a\n```ts\n**b**\n\n- c")).toEqual([
      paragraph(text("a")),
      paragraph(text("```ts\n**b**\n\n- c")),
    ]);
  });

  it("survives very deep nesting", () => {
    expect(() => parseMarkdown(`${">".repeat(20_000)} a`)).not.toThrow();
    expect(() => parseMarkdown(`${"- ".repeat(20_000)}a`)).not.toThrow();
  });
});

describe("plain messages", () => {
  it("formats nothing but fenced blocks", () => {
    expect(parsePlain("# a **b**\n\n```js\nc\n```")).toEqual([
      paragraph(text("# a **b**")),
      { type: "code", lang: "js", code: "c" },
    ]);
  });
});
