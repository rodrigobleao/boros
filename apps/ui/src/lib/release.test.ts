import { describe, expect, it } from "vitest";
import { MAJOR_QUESTION, requestMajor } from "./release";

describe("the major release button", () => {
  it("sends nothing when the user cancels", async () => {
    const posted: string[] = [];
    const r = await requestMajor({
      confirm: () => false,
      post: async (path) => {
        posted.push(path);
        return { reply: "" };
      },
    });
    expect(r).toBeNull();
    expect(posted).toEqual([]);
  });

  it("asks, then sends the user's command and shows the heart's reply", async () => {
    const asked: string[] = [];
    const posted: string[] = [];
    const r = await requestMajor({
      confirm: (q) => {
        asked.push(q);
        return true;
      },
      post: async (path) => {
        posted.push(path);
        return { reply: "boros releases v1.0.0 once main is green; the digest records it." };
      },
    });
    expect(asked).toEqual([MAJOR_QUESTION]);
    expect(posted).toEqual(["/api/release/major"]);
    expect(r).toEqual({ ok: true, text: expect.stringContaining("v1.0.0") });
  });

  it("shows the heart's error", async () => {
    const r = await requestMajor({
      confirm: () => true,
      post: async () => {
        throw new Error("confirm with Face ID / Touch ID");
      },
    });
    expect(r).toEqual({ ok: false, text: "confirm with Face ID / Touch ID" });
  });
});
