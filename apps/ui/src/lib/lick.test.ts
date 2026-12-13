import { describe, expect, it, vi } from "vitest";
import { askHeadToEdit, lickCard } from "./lick";

const SESSION = {
  project: "app",
  kind: "head",
  state: "waiting_user",
  title: "UI-22 · Lick button",
  cardId: null,
  runtime: "claude",
  tier: "reasoning",
  role: "head",
  costUsd: 0,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
};
const card = { id: "UI-22", title: "Lick button" };

function fakes(created = true) {
  return {
    request: vi.fn(
      async (_method: string, path: string, _body?: unknown): Promise<unknown> =>
        path.endsWith("/chat") ? { session: { ...SESSION, id: "chat-1" }, created } : { ok: true },
    ),
    openChat: vi.fn(async (_id: string) => {}),
  };
}

describe("licking a backlog card", () => {
  it("opens the card's chat with the lick message, which the heart sends", async () => {
    const deps = fakes();
    await lickCard("app", card, deps);
    expect(deps.request.mock.calls).toEqual([
      ["POST", "/api/projects/app/cards/UI-22/chat", { message: "lick UI-22: Lick button" }],
    ]);
    expect(deps.openChat).toHaveBeenCalledWith("chat-1");
  });

  it("only opens the chat the card already has", async () => {
    const deps = fakes(false);
    await lickCard("app", card, deps);
    expect(deps.request).toHaveBeenCalledTimes(1);
    expect(deps.openChat).toHaveBeenCalledWith("chat-1");
  });

  it("opens the chat only after the heart answered", async () => {
    const deps = fakes();
    await lickCard("app", card, deps);
    expect(deps.openChat).toHaveBeenCalledAfter(deps.request);
  });

  it("stays on the board and passes on the error when the chat cannot be opened", async () => {
    const deps = fakes();
    deps.request.mockRejectedValue(new Error("heart unreachable"));
    await expect(lickCard("app", card, deps)).rejects.toThrow("heart unreachable");
    expect(deps.openChat).not.toHaveBeenCalled();
  });

  it("opens nothing when the heart answers without a session", async () => {
    const deps = fakes();
    deps.request.mockResolvedValue({});
    await expect(lickCard("app", card, deps)).rejects.toThrow();
    expect(deps.openChat).not.toHaveBeenCalled();
  });
});

describe("asking the head to edit a card", () => {
  it("lets a new card chat start with the request", async () => {
    const deps = fakes();
    await askHeadToEdit("app", "UI-22", deps);
    expect(deps.request).toHaveBeenCalledTimes(1);
    expect(deps.openChat).toHaveBeenCalledWith("chat-1");
  });

  it("tells the card's open chat, which does not start again", async () => {
    const deps = fakes(false);
    await askHeadToEdit("app", "UI-22", deps);
    expect(deps.request).toHaveBeenLastCalledWith("POST", "/api/chat", {
      sessionId: "chat-1",
      text: "edit UI-22",
    });
  });
});

describe("the lick message of an issue card", () => {
  it("names a single-repo project's card as #number", async () => {
    const deps = fakes();
    await lickCard("app", { id: "app#22", title: "Lick button" }, deps, true);
    expect(deps.request.mock.calls[0]?.[2]).toEqual({ message: "lick #22: Lick button" });
  });

  it("names a multi-repo project's card as repo#number", async () => {
    const deps = fakes();
    await lickCard("app", { id: "app#22", title: "Lick button" }, deps, false);
    expect(deps.request.mock.calls[0]?.[2]).toEqual({ message: "lick app#22: Lick button" });
  });
});
