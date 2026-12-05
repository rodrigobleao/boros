import { describe, expect, it, vi } from "vitest";
import { askHeadToEdit, lickCard } from "./lick";

const card = { id: "UI-22", title: "Lick button" };

function fakes() {
  return {
    request: vi.fn(
      async (_method: string, path: string, _body?: unknown): Promise<unknown> =>
        path === "/api/head" ? { id: "head-1" } : { ok: true },
    ),
    openChat: vi.fn(async () => {}),
  };
}

describe("licking a backlog card", () => {
  it("sends 'lick <id>: <title>' to the project's head session", async () => {
    const deps = fakes();
    await lickCard("app", card, deps);
    expect(deps.request.mock.calls).toEqual([
      ["POST", "/api/head", { project: "app" }],
      ["POST", "/api/chat", { sessionId: "head-1", text: "lick UI-22: Lick button" }],
    ]);
  });

  it("opens the chat only after the message was sent", async () => {
    const deps = fakes();
    await lickCard("app", card, deps);
    expect(deps.openChat).toHaveBeenCalledAfter(deps.request);
    expect(deps.request).toHaveBeenCalledTimes(2);
  });

  it("stays on the board and passes on the error when the message cannot be sent", async () => {
    const deps = fakes();
    deps.request.mockImplementation(async (_method, path) => {
      if (path === "/api/chat") throw new Error("heart unreachable");
      return { id: "head-1" };
    });
    await expect(lickCard("app", card, deps)).rejects.toThrow("heart unreachable");
    expect(deps.openChat).not.toHaveBeenCalled();
  });

  it("sends nothing when the head answers without a session id", async () => {
    const deps = fakes();
    deps.request.mockResolvedValue({});
    await expect(lickCard("app", card, deps)).rejects.toThrow();
    expect(deps.request).toHaveBeenCalledTimes(1);
    expect(deps.openChat).not.toHaveBeenCalled();
  });
});

describe("asking the head to edit a card", () => {
  it("sends 'edit <id>' to the project's head session, then opens the chat", async () => {
    const deps = fakes();
    await askHeadToEdit("app", "UI-23", deps);
    expect(deps.request.mock.calls).toEqual([
      ["POST", "/api/head", { project: "app" }],
      ["POST", "/api/chat", { sessionId: "head-1", text: "edit UI-23" }],
    ]);
    expect(deps.openChat).toHaveBeenCalledAfter(deps.request);
  });
});
