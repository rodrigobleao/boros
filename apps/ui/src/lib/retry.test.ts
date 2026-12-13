import { describe, expect, it, vi } from "vitest";
import { retryCard } from "./retry";

function fakes({ confirmed = true } = {}) {
  return {
    confirm: vi.fn((_question: string) => confirmed),
    request: vi.fn(async (_method: string, _path: string): Promise<unknown> => ({ ok: true })),
  };
}

describe("retrying a blocked card", () => {
  it("asks the user to confirm, naming the card", async () => {
    const deps = fakes();
    await retryCard("app", "APP-1", deps);
    expect(deps.confirm).toHaveBeenCalledWith("Retry APP-1 from its existing branch?");
  });

  it("calls the retry endpoint once confirmed", async () => {
    const deps = fakes();
    await expect(retryCard("app", "APP-1", deps)).resolves.toBe(true);
    expect(deps.request.mock.calls).toEqual([["POST", "/api/cards/app/APP-1/retry"]]);
  });

  it("URL-encodes the project and the card id", async () => {
    const deps = fakes();
    await retryCard("app", "boros#12", deps);
    expect(deps.request.mock.calls).toEqual([["POST", "/api/cards/app/boros%2312/retry"]]);
  });

  it("sends nothing when the user cancels", async () => {
    const deps = fakes({ confirmed: false });
    await expect(retryCard("app", "APP-1", deps)).resolves.toBe(false);
    expect(deps.request).not.toHaveBeenCalled();
  });

  it("passes on the heart's error when the request fails", async () => {
    const deps = fakes();
    deps.request.mockRejectedValue(new Error("APP-1 is ready, not blocked"));
    await expect(retryCard("app", "APP-1", deps)).rejects.toThrow("APP-1 is ready, not blocked");
  });
});
