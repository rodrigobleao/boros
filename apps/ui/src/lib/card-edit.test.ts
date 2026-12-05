import type { Card } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import { checkEdit, editFields, editForm, isEditable, saveCardEdit } from "./card-edit";

function card(over: Partial<Card> = {}): Card {
  return {
    id: "APP-1",
    title: "Login",
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1000,
    acceptance: ["it works"],
    description: "Why.",
    createdAt: "2026-01-01T00:00:00Z",
    references: [],
    ...over,
  };
}

const idea = card({ status: "backlog", backlog: "near-term", writeScope: [], acceptance: [] });

describe("which cards can be edited", () => {
  it.each(["backlog", "ready"] as const)("allows editing a %s card", (status) => {
    expect(isEditable(card({ status }))).toBe(true);
  });

  it.each([
    "in_progress",
    "review",
    "needs_decision",
    "blocked",
    "awaiting_approval",
    "done",
    "cancelled",
  ] as const)("does not allow editing a %s card", (status) => {
    expect(isEditable(card({ status }))).toBe(false);
  });
});

describe("the edit form", () => {
  it("edits title, description and lane of a backlog card", () => {
    expect(editFields(idea)).toEqual(["title", "description", "lane"]);
  });

  it("edits title, description, token budget and critical priority of a Ready card", () => {
    expect(editFields(card())).toEqual(["title", "description", "tokenBudget", "priorityCritical"]);
  });

  it("starts with the card's values", () => {
    expect(editForm(card({ priorityCritical: true }))).toEqual({
      title: "Login",
      description: "Why.",
      lane: "near-term",
      tokenBudget: "1000",
      priorityCritical: true,
    });
  });

  it("starts with an empty description when the card has none", () => {
    expect(editForm(card({ description: undefined })).description).toBe("");
  });
});

describe("the changed fields", () => {
  it("is empty for an untouched form", () => {
    expect(checkEdit(card(), editForm(card()))).toEqual({ changes: {}, problems: [] });
  });

  it("holds only what changed on a Ready card", () => {
    const form = { ...editForm(card()), tokenBudget: " 5000 ", priorityCritical: true };
    expect(checkEdit(card(), form).changes).toEqual({ tokenBudget: 5000, priorityCritical: true });
  });

  it("holds the new lane of a backlog card", () => {
    const form = { ...editForm(idea), lane: "long-term" as const };
    expect(checkEdit(idea, form).changes).toEqual({ lane: "long-term" });
  });

  it("ignores surrounding whitespace", () => {
    const form = { ...editForm(card()), title: " Login ", description: "Why.\n" };
    expect(checkEdit(card(), form).changes).toEqual({});
  });

  it("trims the new title and description", () => {
    const form = { ...editForm(card()), title: " Sign in ", description: " Because.\n" };
    expect(checkEdit(card(), form).changes).toEqual({ title: "Sign in", description: "Because." });
  });

  it("never holds fields the card's status does not edit", () => {
    const form = { ...editForm(idea), tokenBudget: "5", priorityCritical: true };
    expect(checkEdit(idea, form)).toEqual({ changes: {}, problems: [] });
  });

  it("leaves out an absent description that stays empty", () => {
    const bare = card({ description: undefined });
    expect(checkEdit(bare, editForm(bare))).toEqual({ changes: {}, problems: [] });
  });
});

describe("invalid input", () => {
  const problems = (over: Partial<ReturnType<typeof editForm>>) =>
    checkEdit(card(), { ...editForm(card()), ...over }).problems;

  it("reports an empty title", () => {
    expect(problems({ title: "  " })).toEqual(["Title cannot be empty."]);
  });

  it.each(["", "0", "-5", "1.5", "1e3", "abc", "99999999999999999999"])(
    "reports the token budget '%s'",
    (tokenBudget) => {
      expect(problems({ tokenBudget })).toEqual(["Token budget must be a positive integer."]);
    },
  );

  it("reports a description that was emptied", () => {
    expect(problems({ description: "" })).toEqual(["Description cannot be empty."]);
  });

  it("reports what the heart's schema refuses", () => {
    expect(problems({ description: "## Acceptance criteria" })).toEqual([
      expect.stringMatching(/^Description: must not contain the headings/),
    ]);
  });
});

describe("saving an edit", () => {
  const request = () => vi.fn(async (_method: string, _path: string, _body?: unknown) => ({ ok: true }));

  it("sends only the changed fields to the card's edit endpoint", async () => {
    const send = request();
    await saveCardEdit("app", card(), { ...editForm(card()), title: "Sign in" }, send);
    expect(send.mock.calls).toEqual([["POST", "/api/cards/app/APP-1/edit", { title: "Sign in" }]]);
  });

  it("calls nothing when nothing changed", async () => {
    const send = request();
    await saveCardEdit("app", card(), editForm(card()), send);
    expect(send).not.toHaveBeenCalled();
  });

  it("calls nothing on invalid input", async () => {
    const send = request();
    const form = { ...editForm(card()), title: "" };
    await expect(saveCardEdit("app", card(), form, send)).rejects.toThrow("Title cannot be empty.");
    expect(send).not.toHaveBeenCalled();
  });

  it("passes on the heart's error", async () => {
    const send = request();
    send.mockRejectedValue(new Error("cannot edit app/APP-1: APP-1 is running"));
    const form = { ...editForm(card()), title: "Sign in" };
    await expect(saveCardEdit("app", card(), form, send)).rejects.toThrow("APP-1 is running");
  });
});
