import { describe, expect, it } from "vitest";
import { numberedAdr, renumberAdrText } from "./adr-numbering";

describe("numbered ADR files", () => {
  it("reads the folder, number and name of a numbered ADR", () => {
    expect(numberedAdr("docs/adr/0062-adr-numbers.md")).toEqual({
      path: "docs/adr/0062-adr-numbers.md",
      folder: "docs/adr",
      number: 62,
      digits: "0062",
      rest: "adr-numbers.md",
    });
  });

  it("ignores files that are not numbered ADRs", () => {
    for (const path of [
      "docs/adr/README.md",
      "docs/adr/0062-x.txt",
      "docs/0062-x.md",
      "db/migrations/0062-x.ts",
    ])
      expect([path, numberedAdr(path)]).toEqual([path, null]);
  });
});

describe("renumbering an ADR's links", () => {
  const renames = [{ from: "docs/adr/0062-ledger.md", to: "docs/adr/0064-ledger.md" }];

  it("rewrites links, their text and mentions of the old number", () => {
    const text = [
      "See [ADR 0062](docs/adr/0062-ledger.md) and [0062](0062-ledger.md#context).",
      "The ledger (ADR 0062) keeps ADR 0061 as it is.",
    ].join("\n");
    expect(renumberAdrText(text, renames)).toBe(
      [
        "See [ADR 0064](docs/adr/0064-ledger.md) and [0064](0064-ledger.md#context).",
        "The ledger (ADR 0064) keeps ADR 0061 as it is.",
      ].join("\n"),
    );
  });

  it("moves the title of the renamed ADR itself", () => {
    expect(
      renumberAdrText("# 0062. Ledger\n\n- Status: accepted\n", renames, "docs/adr/0064-ledger.md"),
    ).toBe("# 0064. Ledger\n\n- Status: accepted\n");
  });

  it("leaves other numbers and other links alone", () => {
    const text = "Links [0042](0042-other.md); version 0062 of a schema.";
    expect(renumberAdrText(text, renames)).toBe(text);
  });
});
