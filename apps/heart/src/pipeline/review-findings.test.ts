import { describe, expect, it } from "vitest";
import type { ChewVerdict, ReviewFinding } from "../sessions/protocol";
import {
  anchorGone,
  anchorLines,
  anchorsGone,
  deferral,
  isEssential,
  plainPath,
  presentAnchor,
  sameAnchor,
} from "./review-findings";

const blocking = (summary: string, extra: Partial<ReviewFinding> = {}): ReviewFinding => ({
  severity: "blocking",
  summary,
  ...extra,
});

describe("a finding's class", () => {
  it("blocks on every round for correctness, security, acceptance, docs and no class at all", () => {
    expect(
      [undefined, "correctness", "security", "acceptance", "docs"].map((c) =>
        isEssential({ ...(c ? { class: c as ReviewFinding["class"] } : {}) }),
      ),
    ).toEqual([true, true, true, true, true]);
  });

  it("does not block on later rounds for tests, refactor and style", () => {
    expect((["tests", "refactor", "style"] as const).map((c) => isEssential({ class: c }))).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe("a finding's anchor", () => {
  it("reads the quoted code without line numbers, diff markers or spacing", () => {
    expect(anchorLines("12: const a =  1;\n+ return a;\n13:\n")).toEqual(["const a = 1;", "return a;"]);
  });

  it("is the same for a reworded finding quoting the same code in the same file", () => {
    const before = blocking("drops a card", {
      file: "src/a.ts",
      line: "12",
      evidence: "12: cards.filter(ok)",
    });
    const after = blocking("loses cancelled cards", {
      file: "src/a.ts",
      line: "14",
      evidence: "14: cards.filter(ok)",
    });
    expect(sameAnchor(before, after)).toBe(true);
  });

  it("differs for other code, another file, or a line alone when one quotes code", () => {
    const a = blocking("x", { file: "src/a.ts", line: "1", evidence: "1: one()" });
    expect(sameAnchor(a, { ...a, evidence: "1: two()" })).toBe(false);
    expect(sameAnchor(a, { ...a, file: "src/b.ts" })).toBe(false);
    expect(sameAnchor(a, blocking("y", { file: "src/a.ts", line: "1" }))).toBe(false);
  });

  it("differs when two quotes share only a common line such as a return", () => {
    const a = blocking("x", { file: "src/a.ts", evidence: "3: const r = parse(input);\n4: return result;" });
    const b = blocking("y", { file: "src/a.ts", evidence: "9: log(token);\n10: return result;" });
    expect(sameAnchor(a, b)).toBe(false);
  });

  it("falls back to the line when neither finding quotes code", () => {
    const a = blocking("x", { file: "src/a.ts", line: "3", rule: "r" });
    expect(sameAnchor(a, blocking("y", { file: "src/a.ts", line: "3" }))).toBe(true);
  });

  it("records only quoted code that is in the file, whole lines or parts of one", () => {
    expect(presentAnchor("12: list[0].id\nThe list may be empty.", "const id = list[0].id;\n")).toEqual([
      "list[0].id",
    ]);
    expect(presentAnchor("12: list[0].id", null)).toEqual([]);
  });

  it("is gone when no anchor line is left in the file, or the file is deleted", () => {
    const anchor = ["cards.filter(ok)"];
    expect(anchorGone(anchor, "const cards = all;\n")).toBe(true);
    expect(anchorGone(anchor, null)).toBe(true);
    expect(anchorGone(anchor, "  cards.filter(ok)\n")).toBe(false);
    expect(anchorGone([], "")).toBe(false);
  });

  it("is not gone while the quoted part of a line is still there", () => {
    expect(anchorGone(["list[0].id"], "const id = list[0].id;\n")).toBe(false);
  });

  it("reads only plain paths inside the repository", () => {
    expect([
      plainPath("./src/a.ts"),
      plainPath("/etc/passwd"),
      plainPath("../x"),
      plainPath("src/**"),
      plainPath("src/{a,b}.ts"),
      plainPath(undefined),
    ]).toEqual(["src/a.ts", null, null, null, null, null]);
  });
});

describe("the anchor check of earlier findings", () => {
  const earlier = [
    { id: 1, state: "open", file: "src/a.ts", anchor: ["old()"] },
    { id: 2, state: "open", file: "src/a.ts", anchor: ["kept()"] },
    { id: 3, state: "resolved", file: "src/a.ts", anchor: ["gone()"] },
    { id: 4, state: "open", file: "src/a.ts", anchor: ["said()"] },
    { id: 5, state: "open", file: "src/b.ts", anchor: ["unread()"] },
    { id: 6, state: "open", file: "src/a.ts" },
  ];
  const verdict: ChewVerdict = {
    verdict: "changes",
    findings: [],
    previous: [{ finding: 4, state: "open" }],
  };

  it("fixes open findings whose code is gone, unless the reviewer says they are still open", async () => {
    const read = async (file: string) => (file === "src/a.ts" ? "kept()\n" : undefined);
    expect(await anchorsGone(earlier, verdict, [], read)).toEqual([1]);
  });

  it("leaves a finding the round raises again", async () => {
    const read = async () => "nothing\n";
    expect(await anchorsGone(earlier, verdict, [blocking("x", { previous: 1 })], read)).toEqual([2, 5]);
  });
});

describe("deferral on later rounds", () => {
  const raised = [
    blocking("bug", { class: "correctness" }),
    blocking("rename", { class: "style" }),
    { severity: "nit" as const, summary: "wording" },
    blocking("old style finding", { class: "style", previous: 1 }),
    { severity: "pre_existing" as const, summary: "old bug" },
  ];

  it("defers nothing on a pull request's first review", () => {
    expect(deferral(true, raised)).toEqual({ kept: raised, deferred: [] });
  });

  it("defers new nits and new findings that are not essential", () => {
    const split = deferral(false, raised);
    expect(split.deferred.map((f) => f.summary)).toEqual(["rename", "wording"]);
    expect(split.kept.map((f) => f.summary)).toEqual(["bug", "old style finding", "old bug"]);
  });
});
