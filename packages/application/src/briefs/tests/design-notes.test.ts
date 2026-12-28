import { describe, expect, it } from "vitest";
import { joinDesignNotes, listDesignNotesNamedIn } from "../design-notes.ts";

const KITS = "docs/design/kits.md";
const STORE = "docs/design/store.md";

describe("the design notes that an intent names", () => {
  it.each([
    ["the whole intent", "docs/design/kits.md"],
    ["at the start", "docs/design/kits.md says how."],
    ["after a space", "Follow docs/design/kits.md for this."],
    ["at the start of a line", "Build the kits.\ndocs/design/kits.md\nsays how."],
    ["after a tab", "Follow:\tdocs/design/kits.md"],
    ["in double quotes", 'Follow "docs/design/kits.md" here.'],
    ["in single quotes", "Follow 'docs/design/kits.md' here."],
    ["in curled double quotes", "Follow “docs/design/kits.md” here."],
    ["in curled single quotes", "Follow ‘docs/design/kits.md’ here."],
    ["in backticks", "Follow `docs/design/kits.md` here."],
    ["in parentheses", "Build the kits (docs/design/kits.md) now."],
    ["as the target of a link of markdown", "Follow [the note](docs/design/kits.md) here."],
    ["before the period of a sentence", "Follow docs/design/kits.md. Then stop."],
    ["before the period that ends the intent", "Follow docs/design/kits.md."],
    ["before three periods", "Follow docs/design/kits.md... and stop."],
    ["before a comma", "Follow docs/design/kits.md, and stop."],
    ["before a colon", "In docs/design/kits.md: the shape."],
    ["before a semicolon", "Follow docs/design/kits.md; then stop."],
    ["before a parenthesis and a period", "Build the kits (see docs/design/kits.md)."],
    ["before a backtick and a period", "Follow `docs/design/kits.md`."],
    ["before a period and a parenthesis", "(Follow docs/design/kits.md.)"],
  ])("hold one that stands alone: %s", (_where, intent) => {
    expect(listDesignNotesNamedIn(intent)).toEqual([KITS]);
  });

  it.each([
    "docs/design/a.md",
    "docs/design/Agent-Texts_2.v3.md",
    "docs/design/_draft.md",
    "docs/design/-draft.md",
    "docs/design/2026.md",
    "docs/design/a.md.md",
  ])("hold one whose name is made of letters, digits, periods, underscores and dashes: %s", (path) => {
    expect(listDesignNotesNamedIn(`Follow ${path}.`)).toEqual([path]);
  });

  it.each([
    ["nothing", ""],
    ["no path", "Let readers search the catalogue by author."],
    ["another folder", "Follow docs/adr/0009-effects.md here."],
    ["a file beside the folder", "Follow docs/design.md here."],
    ["a folder with a longer name", "Follow docs/designs/kits.md here."],
    ["the folder alone", "Read docs/design/ first."],
    ["a sub folder", "Follow docs/design/old/kits.md here."],
    ["the folder above", "Follow docs/design/../kits.md here."],
    ["the folder above, and back", "Follow docs/design/../design/kits.md here."],
    ["the end of a longer path", "Follow x/docs/design/kits.md here."],
    ["the end of a path from the root", "Follow /docs/design/kits.md here."],
    ["the end of a path from here", "Follow ./docs/design/kits.md here."],
    ["the end of a longer word", "Follow mydocs/design/kits.md here."],
    ["a path in a commit", "Follow main:docs/design/kits.md here."],
    ["a link", "Follow https://host/o/r/blob/main/docs/design/kits.md here."],
    ["a link in parentheses", "Follow [it](https://host/o/r/blob/main/docs/design/kits.md) here."],
    ["another ending", "Follow docs/design/kits.txt here."],
    ["an ending with no period", "Follow docs/design/kitsmd here."],
    ["a longer ending", "Follow docs/design/kits.mdx here."],
    ["a longer ending in another alphabet", "Follow docs/design/kits.mdé here."],
    ["a digit after the ending", "Follow docs/design/kits.md5 here."],
    ["a digit of another script after the ending", "Follow docs/design/kits.md\u0663 here."],
    ["an underscore after the ending", "Follow docs/design/kits.md_old here."],
    ["a dash after the ending", "Follow docs/design/kits.md-old here."],
    ["a second ending", "Follow docs/design/kits.md.bak here."],
    ["a second ending after two periods", "Follow docs/design/kits.md..bak here."],
    ["a path that goes on", "Follow docs/design/kits.md/b here."],
    ["a name that starts with a period", "Follow docs/design/.kits.md here."],
    ["an ending with no name", "Follow docs/design/.md here."],
    ["a name with a space", "Follow docs/design/the kits.md here."],
    ["a name with another character", "Follow docs/design/k+its.md here."],
  ])("hold none for %s", (_what, intent) => {
    expect(listDesignNotesNamedIn(intent)).toEqual([]);
  });

  it("are listed once each, in the order in which each is named first", () => {
    const intent =
      "Follow docs/design/store.md and `docs/design/kits.md`, but not x/docs/design/api.md.\nWhere docs/design/kits.md is silent, docs/design/store.md rules, then docs/design/exits.md.";
    expect(listDesignNotesNamedIn(intent)).toEqual([STORE, KITS, "docs/design/exits.md"]);
  });

  it("are the same when the same intent is read again", () => {
    const intent = "Follow docs/design/kits.md.";
    expect([listDesignNotesNamedIn(intent), listDesignNotesNamedIn(intent)]).toEqual([[KITS], [KITS]]);
  });
});

describe("the text of the design notes that a brief joins", () => {
  const CUT_NOTE =
    "[This design note is longer than what a brief joins, so it was cut here. The rest of it is in the file docs/design/kits.md.]";

  it("shows a note whole, blank ends too, under a line that says its path", () => {
    expect(joinDesignNotes([{ path: KITS, text: "\n# Kits\n\nThree things.\n" }], 100)).toBe(
      "A design note that the request names, as the trunk holds it: docs/design/kits.md\n\n# Kits\n\nThree things.\n",
    );
  });

  it.each([
    ["one character under the limit", "123456789"],
    ["exactly at the limit", "1234567890"],
  ])("shows a note whole when it is %s", (_length, text) => {
    expect(joinDesignNotes([{ path: KITS, text }], 10)).toBe(
      `A design note that the request names, as the trunk holds it: docs/design/kits.md\n${text}`,
    );
  });

  it("cuts a note one character over the limit, and says that the rest is in the file", () => {
    expect(joinDesignNotes([{ path: KITS, text: "1234567890x" }], 10)).toBe(
      `A design note that the request names, as the trunk holds it: docs/design/kits.md\n1234567890\n${CUT_NOTE}`,
    );
  });

  it("says that the trunk does not hold a note it gave no text for", () => {
    expect(joinDesignNotes([{ path: KITS, text: undefined }], 10)).toBe(
      "The request names a design note that the trunk does not hold: docs/design/kits.md",
    );
  });

  it("shows an empty note as one that the trunk holds", () => {
    expect(joinDesignNotes([{ path: KITS, text: "" }], 10)).toBe(
      "A design note that the request names, as the trunk holds it: docs/design/kits.md\n",
    );
  });

  it("joins the notes in the order given, each held to the limit by itself", () => {
    const notes = [
      { path: STORE, text: "One file." },
      { path: "docs/design/gone.md", text: undefined },
      { path: KITS, text: "1234567890x" },
    ];
    expect(joinDesignNotes(notes, 10)).toBe(
      [
        "A design note that the request names, as the trunk holds it: docs/design/store.md\nOne file.",
        "The request names a design note that the trunk does not hold: docs/design/gone.md",
        `A design note that the request names, as the trunk holds it: docs/design/kits.md\n1234567890\n${CUT_NOTE}`,
      ].join("\n\n"),
    );
  });

  it("is empty when no note is named", () => {
    expect(joinDesignNotes([], 10)).toBe("");
  });
});

describe("the room that the design notes of one brief share", () => {
  const API = "docs/design/api.md";
  const LONGEST_LIMIT_CHARS = 50_000;
  const DEFAULT_LIMIT_CHARS = 30_000;

  const whole = (path: string, text: string) =>
    `A design note that the request names, as the trunk holds it: ${path}\n${text}`;
  const cut = (path: string, shown: string) =>
    `${whole(path, shown)}\n[This design note is longer than what a brief joins, so it was cut here. The rest of it is in the file ${path}.]`;
  const withNoRoom = (path: string) =>
    `The request names a design note that the trunk holds and this brief has no room for. Read it in the file: ${path}`;
  const missing = (path: string) => `The request names a design note that the trunk does not hold: ${path}`;

  it("is taken in the order in which the notes are given", () => {
    const kits = { path: KITS, text: "k".repeat(25_000) };
    const store = { path: STORE, text: "s".repeat(25_000) };
    const api = { path: API, text: "a".repeat(20_000) };

    expect(joinDesignNotes([kits, store, api], DEFAULT_LIMIT_CHARS)).toBe(
      [whole(KITS, kits.text), whole(STORE, store.text), cut(API, "a".repeat(10_000))].join("\n\n"),
    );
    expect(joinDesignNotes([api, store, kits], DEFAULT_LIMIT_CHARS)).toBe(
      [whole(API, api.text), whole(STORE, store.text), cut(KITS, "k".repeat(15_000))].join("\n\n"),
    );
  });

  it.each([
    ["one character before the end of the room", 9_999],
    ["exactly at the end of the room", 10_000],
  ])("shows whole a note that ends %s", (_where, chars) => {
    const notes = [
      { path: KITS, text: "k".repeat(50_000) },
      { path: STORE, text: "s".repeat(chars) },
    ];
    expect(joinDesignNotes(notes, LONGEST_LIMIT_CHARS)).toBe(
      [whole(KITS, "k".repeat(50_000)), whole(STORE, "s".repeat(chars))].join("\n\n"),
    );
  });

  it("cuts a note that ends one character after the end of the room, and says that the rest is in the file", () => {
    const notes = [
      { path: KITS, text: "k".repeat(50_000) },
      { path: STORE, text: "s".repeat(10_001) },
    ];
    expect(joinDesignNotes(notes, LONGEST_LIMIT_CHARS)).toBe(
      [whole(KITS, "k".repeat(50_000)), cut(STORE, "s".repeat(10_000))].join("\n\n"),
    );
  });

  it("shows one character of a note when there is room for one", () => {
    const notes = [
      { path: KITS, text: "k".repeat(50_000) },
      { path: STORE, text: "s".repeat(9_999) },
      { path: API, text: "api" },
    ];
    expect(joinDesignNotes(notes, LONGEST_LIMIT_CHARS)).toBe(
      [whole(KITS, "k".repeat(50_000)), whole(STORE, "s".repeat(9_999)), cut(API, "a")].join("\n\n"),
    );
  });

  it("is taken by what is shown of a note that was cut, and not by the rest of it", () => {
    const notes = [
      { path: KITS, text: "k".repeat(200_000) },
      { path: STORE, text: "s".repeat(30_000) },
    ];
    expect(joinDesignNotes(notes, DEFAULT_LIMIT_CHARS)).toBe(
      [cut(KITS, "k".repeat(30_000)), whole(STORE, "s".repeat(30_000))].join("\n\n"),
    );
  });

  it("leaves none of its text shown for each note after it is used up, and names the note all the same", () => {
    const notes = [
      { path: KITS, text: "k".repeat(30_000) },
      { path: STORE, text: "s".repeat(30_001) },
      { path: API, text: "a" },
      { path: "docs/design/empty.md", text: "" },
      { path: "docs/design/gone.md", text: undefined },
      { path: "docs/design/exits.md", text: "e".repeat(30_001) },
    ];
    expect(joinDesignNotes(notes, DEFAULT_LIMIT_CHARS)).toBe(
      [
        whole(KITS, "k".repeat(30_000)),
        cut(STORE, "s".repeat(30_000)),
        withNoRoom(API),
        whole("docs/design/empty.md", ""),
        missing("docs/design/gone.md"),
        withNoRoom("docs/design/exits.md"),
      ].join("\n\n"),
    );
  });

  it("is not taken by a note that the trunk does not hold", () => {
    const notes = [
      { path: "docs/design/gone.md", text: undefined },
      { path: KITS, text: "k".repeat(50_000) },
      { path: "docs/design/lost.md", text: undefined },
      { path: STORE, text: "s".repeat(10_000) },
    ];
    expect(joinDesignNotes(notes, LONGEST_LIMIT_CHARS)).toBe(
      [
        missing("docs/design/gone.md"),
        whole(KITS, "k".repeat(50_000)),
        missing("docs/design/lost.md"),
        whole(STORE, "s".repeat(10_000)),
      ].join("\n\n"),
    );
  });

  it("holds whole one note as long as the policy allows at most", () => {
    const text = "k".repeat(LONGEST_LIMIT_CHARS);
    expect(joinDesignNotes([{ path: KITS, text }], LONGEST_LIMIT_CHARS)).toBe(whole(KITS, text));
  });

  it("holds whole two notes as long as the default limit of the policy", () => {
    const notes = [
      { path: KITS, text: "k".repeat(DEFAULT_LIMIT_CHARS) },
      { path: STORE, text: "s".repeat(DEFAULT_LIMIT_CHARS) },
    ];
    expect(joinDesignNotes(notes, DEFAULT_LIMIT_CHARS)).toBe(
      [whole(KITS, "k".repeat(30_000)), whole(STORE, "s".repeat(30_000))].join("\n\n"),
    );
  });
});
