import { describe, expect, it } from "vitest";
import {
  cardIdOfFileName,
  cardMentions,
  closesLine,
  displayCardRef,
  displayCardRefs,
  fileSafeCardRef,
  isAmbiguousCardRef,
  parseCardRef,
  resolveCardRef,
} from "./card-ref";
import { branchName, Card, closesCardIssue, isSingleRepo, pullRequestTitle } from "./domain";

const cards = [{ id: "web#12", alias: "WEB-3" }, { id: "api#12" }, { id: "api#7", alias: "API-1" }];

describe("card references", () => {
  it("parses #12, repo#12 and old ids", () => {
    expect(parseCardRef("#12")).toEqual({ kind: "issue", repo: null, number: 12 });
    expect(parseCardRef("web#12")).toEqual({ kind: "issue", repo: "web", number: 12 });
    expect(parseCardRef("WEB-3")).toEqual({ kind: "legacy", id: "WEB-3" });
    expect(parseCardRef("Web#1")).toBeNull();
  });

  it("resolves repo#12, an unambiguous #7 and an old id to the same card", () => {
    expect(resolveCardRef(cards, "api#7")).toEqual({ ok: true, card: cards[2] });
    expect(resolveCardRef(cards, "#7")).toEqual({ ok: true, card: cards[2] });
    expect(resolveCardRef(cards, "API-1")).toEqual({ ok: true, card: cards[2] });
  });

  it("rejects a bare #12 that two repositories have, with a reason", () => {
    const r = resolveCardRef(cards, "#12");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/ambiguous: web#12 and api#12/);
  });

  it("finds a card still read under its old id by its issue", () => {
    const old = [
      { id: "WEB-3", repo: "web", issue: { number: 12 } },
      { id: "API-4", repo: "api", issue: { number: 12 } },
      { id: "API-5", repo: "api", issue: { number: 13 } },
    ];
    expect(resolveCardRef(old, "#13")).toEqual({ ok: true, card: old[2] });
    expect(resolveCardRef(old, "web#12")).toEqual({ ok: true, card: old[0] });
    const r = resolveCardRef(old, "#12");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/ambiguous: WEB-3 and API-4/);
    expect(isAmbiguousCardRef(old, "#12")).toBe(true);
    expect(isAmbiguousCardRef(old, "#13")).toBe(false);
    expect(isAmbiguousCardRef(old, "web#12")).toBe(false);
  });

  it("rejects an unknown reference with a reason", () => {
    expect(resolveCardRef(cards, "web#99")).toEqual({ ok: false, reason: "no card web#99" });
    expect(resolveCardRef(cards, "NOPE-1")).toEqual({ ok: false, reason: "no card NOPE-1" });
    expect(resolveCardRef(cards, "hello").ok).toBe(false);
  });

  it("shows #12 in a single-repo project and repo#12 otherwise", () => {
    expect(displayCardRef("web#12", true)).toBe("#12");
    expect(displayCardRef("web#12", false)).toBe("web#12");
    expect(displayCardRef("WEB-3", true)).toBe("WEB-3");
  });

  it("shows every card id of a text as #12 in a single-repo project", () => {
    const text = "web#12 waits for web#4 and WEB-3; see acme/web#6 and #5";
    expect(displayCardRefs(text, true)).toBe("#12 waits for #4 and WEB-3; see acme/web#6 and #5");
    expect(displayCardRefs(text, false)).toBe(text);
  });

  it("tells a single-repo project by its repositories", () => {
    const repo = (name: string) => ({ name, path: `/r/${name}`, github: `acme/${name}` });
    expect(isSingleRepo({ repos: [repo("web")] })).toBe(true);
    expect(isSingleRepo({ repos: [repo("web"), repo("api")] })).toBe(false);
  });

  it("names files with a reversible, filesystem-safe form", () => {
    expect(fileSafeCardRef("my-web#12")).toBe("my-web-12");
    expect(cardIdOfFileName("my-web-12")).toBe("my-web#12");
    expect(cardIdOfFileName("WEB-3")).toBe("WEB-3");
  });

  it("finds repo#12 and old ids in prose, never a bare #12 or owner/repo#12", () => {
    expect(cardMentions("after web#4 and WEB-3, see #5 and acme/web#6; web#4 again")).toEqual([
      "web#4",
      "WEB-3",
    ]);
  });

  it("closes an issue of another repository with owner/repo#n", () => {
    expect(closesLine("acme/web", "acme/web", 4)).toBe("Closes #4");
    expect(closesLine("acme/api", "acme/web", 4)).toBe("Closes acme/api#4");
  });

  it("names a new card's branch after its issue number", () => {
    expect(branchName({ type: "feat", id: "web#12", title: "Password reset" })).toBe(
      "feat/12-password-reset",
    );
    expect(branchName({ type: "fix", id: "WEB-3", title: "Old" })).toBe("fix/WEB-3-old");
  });

  it("titles a card's pull request in Conventional Commits form without its id", () => {
    expect(pullRequestTitle({ type: "feat", title: "Password reset" })).toBe("feat: Password reset");
  });

  it("closes the card's issue by number, or by owner/repo#n when it lives in another repository", () => {
    const project = {
      repos: [
        { name: "web", path: "/w", github: "acme/web" },
        { name: "api", path: "/a", github: "acme/api" },
      ],
    };
    const issue = (url: string) => ({ number: 12, url });
    expect(closesCardIssue(project, { id: "web#12", repo: "web", issue: issue("u") })).toBe("Closes #12");
    expect(closesCardIssue(project, { id: "api#12", repo: "web", issue: issue("u") })).toBe(
      "Closes acme/api#12",
    );
    const legacy = { id: "WEB-3", repo: "web", issue: issue("https://github.com/acme/api/issues/12") };
    expect(closesCardIssue(project, legacy)).toBe("Closes acme/api#12");
    expect(closesCardIssue(project, { id: "WEB-3", repo: "web" })).toBeNull();
  });

  it("accepts both identities on a card, and only old ids as aliases", () => {
    expect(Card.shape.id.safeParse("web#12").success).toBe(true);
    expect(Card.shape.id.safeParse("WEB-3").success).toBe(true);
    expect(Card.shape.id.safeParse("#12").success).toBe(false);
    expect(Card.shape.alias.safeParse("web#12").success).toBe(false);
  });
});
