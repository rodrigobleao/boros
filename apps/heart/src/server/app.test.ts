import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CardStatus } from "@boros/shared";
import { describe, expect, it } from "vitest";
import type { Heart } from "../heart";
import { createApp } from "./app";

/** The app over a fake heart whose runner waits for no approval; the card has the given status. */
function setup(status: CardStatus | null) {
  const heart = {
    runner: { approve: () => false },
    cardDetails: async (_project: string, id: string) => (status ? { card: { id, status } } : null),
  };
  const { app } = createApp({
    heart: heart as unknown as Heart,
    settings: {} as never,
    passkeys: {} as never,
    uiDist: join(tmpdir(), "no-ui"),
    settingsRepo: tmpdir(),
    authDisabled: true,
  });
  return async () => {
    const r = await app.request("/api/cards/app/APP-1/approve", { method: "POST" });
    return { status: r.status, body: await r.json() };
  };
}

describe("approving a merge", () => {
  it.each(["merging", "done"] as const)("answers ok to a second approve of a %s card", async (status) => {
    expect(await setup(status)()).toEqual({ status: 200, body: { ok: true } });
  });

  it.each(["awaiting_approval", "blocked", "review"] as const)(
    "refuses an approve of a %s card the heart is not waiting on",
    async (status) => {
      expect((await setup(status)()).body).toEqual({ ok: false });
    },
  );

  it("refuses an approve of an unknown card", async () => {
    expect((await setup(null)()).body).toEqual({ ok: false });
  });
});
